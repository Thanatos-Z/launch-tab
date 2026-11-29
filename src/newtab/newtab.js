import { askAction } from './dialog.js';
import { assetStore, ensureEntries, gear, getAssetKeys, getAssets, includesOrigin, migrateDockData, originOf, sanitizeDockIds } from './storage.js';
import { fetchIcon, hasIconAccess, iconChanges } from './icons.js';
import {
  bindDrag,
  collapseSmallFolders,
  groupIcons,
  moveOutInto as moveOutIntoList,
  moveOutOfFolder,
  moveOutRelative as moveOutRelativeToList,
  moveOutToEnd as moveOutToEndList,
  pinToDock,
  reorderDock,
  reorderIcons,
  unpinFromDock,
  withoutFolder
} from './ordering.js';
import { BUILT_IN_ENGINES, DEFAULT_PREFS, applyNames, applyPrefs, pageSizeFor, prefersCalmMotion, readPrefs, usableTemplate } from './prefs.js';
import './settings/wallpaper.js';

const byId = id => document.getElementById(id);
const grid = byId('grid');
const dockShell = byId('dock-shell');
const dockSettings = byId('dock-settings');
const dockDivider = byId('dock-divider');
const dock = byId('dock');
const launch = byId('launch');
const launchStatus = byId('launch-status');
const folderBackdrop = byId('folder-backdrop');
const folderBar = byId('folder-bar');
const folderName = byId('folder-name');
const folderShell = byId('folder-shell');
const pagination = byId('pagination');
const pageDots = byId('page-dots');
const emptyHint = byId('empty');
const gearTemplate = byId('gear');
const EMPTY_LIST = Object.freeze([]);
const PREF_KEYS = Object.keys(DEFAULT_PREFS);
const scheduleIdle = window.requestIdleCallback
  ? fn => window.requestIdleCallback(fn, { timeout: 1500 })
  : fn => setTimeout(fn, 250);
const statusTimer = new MutationObserver(() => {
  // 所有来源（菜单、编辑器、自动取图）共用一个短暂提示，1 秒后自动清空。
  clearTimeout(statusTimer.timer);
  if (!launchStatus.textContent) return;
  statusTimer.timer = setTimeout(() => { launchStatus.textContent = ''; }, 1000);
});
statusTimer.observe(launchStatus, { childList: true, characterData: true, subtree: true });
const launcherMenu = byId('launcher-menu');
let pageSize = 28;
let prefs = readPrefs();
let prefsHydrated = false;
const pendingPrefChanges = {};
const colorScheme = window.matchMedia?.('(prefers-color-scheme: light)');
colorScheme?.addEventListener?.('change', () => {
  if (prefs.theme === 'system') applyPrefs(prefs);
});
let currentPage = 0;
let rootPage = 0;
let folderId;
let entries = [gear];
let entryById = new Map([[gear.id, gear]]);
let rootEntries = [gear];
let dockIds = [];
let dockIdSet = new Set();
let dockEntries = [];
let folderEntries = new Map();
let folderPreviews = new Map();
let generation = 0;
let dockGeneration = 0;
let ownEntriesWrite = 0;
let ownDockWrite = 0;
const iconURLs = new Map();

function setDockIds(nextDockIds) {
  const cleanDockIds = sanitizeDockIds(nextDockIds, entryById);
  dockIds = cleanDockIds;
  dockIdSet = new Set(cleanDockIds);
  dockEntries = prefs.showDock ? cleanDockIds.map(id => entryById.get(id)).filter(Boolean) : [];
}

function setEntries(next, nextDockIds = dockIds) {
  entries = next;
  const nextById = new Map();
  const nextRoot = [];
  const nextFolderEntries = new Map();
  const nextFolderPreviews = new Map();
  for (const entry of next) {
    nextById.set(entry.id, entry);
    if (!entry.folderId) {
      if (prefs.showDock && entry.id === gear.id) continue;
      nextRoot.push(entry);
    } else {
      let list = nextFolderEntries.get(entry.folderId);
      if (!list) {
        list = [];
        nextFolderEntries.set(entry.folderId, list);
      }
      list.push(entry);
      if (entry.url) {
        let preview = nextFolderPreviews.get(entry.folderId);
        if (!preview) {
          preview = [];
          nextFolderPreviews.set(entry.folderId, preview);
        }
        if (preview.length < 9) preview.push(entry);
      }
    }
  }
  entryById = nextById;
  rootEntries = nextRoot;
  folderEntries = nextFolderEntries;
  folderPreviews = nextFolderPreviews;
  setDockIds(nextDockIds);
}

function showIcon(icon, url) {
  const image = new Image();
  image.alt = '';
  image.decoding = 'async';
  image.src = url;
  icon.replaceChildren(image);
}

function resetIconURLs() {
  for (const url of iconURLs.values()) URL.revokeObjectURL(url);
  iconURLs.clear();
}

function applyIconOrigin(origin, url) {
  if (!url) return;
  for (const icon of launch.querySelectorAll(`[data-origin="${CSS.escape(origin)}"]`)) {
    showIcon(icon, url);
  }
}

function setIconBlob(origin, blob) {
  const previous = iconURLs.get(origin);
  const url = URL.createObjectURL(blob);
  iconURLs.set(origin, url);
  applyIconOrigin(origin, url);
  if (previous) URL.revokeObjectURL(previous);
}

async function refreshIconOrigin(origin) {
  if (!origin || origin === 'reset') {
    resetIconURLs();
    await cacheIcons([
      ...scopedEntries().slice(currentPage * pageSize, (currentPage + 1) * pageSize),
      ...dockEntries
    ]);
    renderGrid();
    renderDock();
    return;
  }
  const blob = await assetStore('readonly', store => store.get(origin)).catch(() => null);
  if (!blob) {
    const previous = iconURLs.get(origin);
    if (previous) {
      URL.revokeObjectURL(previous);
      iconURLs.delete(origin);
    }
    renderGrid();
    renderDock();
    return;
  }
  setIconBlob(origin, blob);
}

async function changeEntries(update, oldOrigin) {
  await navigator.locks.request('launch-tab-entries', async () => {
    const stored = await chrome.storage.local.get(['entries', 'dockIds']);
    const previous = await ensureEntries(stored.entries);
    const next = collapseSmallFolders(update(previous));
    const nextDockIds = sanitizeDockIds(stored.dockIds, next);
    const dockChanged = Array.isArray(stored.dockIds)
      && (nextDockIds.length !== stored.dockIds.length || nextDockIds.some((id, i) => id !== stored.dockIds[i]));
    const payload = {};
    if (next !== previous) {
      payload.entries = next;
      ownEntriesWrite++;
    }
    if (dockChanged) {
      payload.dockIds = nextDockIds;
      ownDockWrite++;
    }
    if (Object.keys(payload).length) {
      try {
        await chrome.storage.local.set(payload);
      } catch (error) {
        if ('entries' in payload) ownEntriesWrite--;
        if ('dockIds' in payload) ownDockWrite--;
        throw error;
      }
    }
    showEntries(next, nextDockIds);
    if (oldOrigin && !includesOrigin(next, oldOrigin)) {
      try {
        await assetStore('readwrite', store => store.delete(oldOrigin));
        const url = iconURLs.get(oldOrigin);
        if (url) {
          URL.revokeObjectURL(url);
          iconURLs.delete(oldOrigin);
        }
      } catch {
        launchStatus.textContent = '入口已保存，但旧图标缓存未清除。';
      }
    }
  });
}

async function changeDockIds(update) {
  await navigator.locks.request('launch-tab-entries', async () => {
    const stored = await chrome.storage.local.get(['entries', 'dockIds']);
    const currentEntries = await ensureEntries(stored.entries);
    const previous = sanitizeDockIds(stored.dockIds, currentEntries);
    const next = sanitizeDockIds(update(previous, currentEntries), currentEntries);
    const changed = !Array.isArray(stored.dockIds)
      || next.length !== stored.dockIds.length
      || next.some((id, i) => id !== stored.dockIds[i]);
    if (changed) {
      ownDockWrite++;
      try {
        await chrome.storage.local.set({ dockIds: next });
      } catch (error) {
        ownDockWrite--;
        throw error;
      }
    }
    showDock(next);
  });
}

function showEntries(next, nextDockIds = dockIds) {
  setEntries(next, nextDockIds);
  renderGrid();
  renderDock();
}

function showDock(nextDockIds) {
  setDockIds(nextDockIds);
  renderDock();
}

function scopedEntries() {
  return folderId ? (folderEntries.get(folderId) ?? EMPTY_LIST) : rootEntries;
}

function collectOrigins(list, source) {
  const origins = new Set();
  if (source) {
    const folderIds = new Set();
    for (const entry of list) {
      if (entry.url) origins.add(originOf(entry.url));
      else if (entry.folder) folderIds.add(entry.id);
    }
    if (folderIds.size) {
      const counts = new Map();
      for (const item of source) {
        if (!item.folderId || !folderIds.has(item.folderId) || !item.url) continue;
        const count = counts.get(item.folderId) ?? 0;
        if (count >= 9) continue;
        counts.set(item.folderId, count + 1);
        origins.add(originOf(item.url));
      }
    }
    return [...origins];
  }
  for (const entry of list) {
    if (entry.url) origins.add(originOf(entry.url));
    else if (entry.folder) {
      for (const child of folderPreviews.get(entry.id) ?? EMPTY_LIST) {
        origins.add(originOf(child.url));
      }
    }
  }
  return [...origins];
}

async function cacheIcons(list, source) {
  const missing = collectOrigins(list, source).filter(origin => !iconURLs.has(origin));
  if (!missing.length) return;
  const blobs = await getAssets(missing).catch(() => new Map());
  for (const [origin, blob] of blobs) {
    if (!blob || iconURLs.has(origin)) continue;
    iconURLs.set(origin, URL.createObjectURL(blob));
  }
}

let openTimer;
let closeTimer;
let closeCleanup;
let backdropTimer;
let folderBoundsCache = null;
const clearFolderBounds = () => { folderBoundsCache = null; };
window.addEventListener('resize', clearFolderBounds, { passive: true });
window.addEventListener('scroll', clearFolderBounds, { passive: true });
async function openFolder(id) {
  clearTimeout(openTimer);
  clearTimeout(closeTimer);
  clearTimeout(backdropTimer);
  closeCleanup?.();
  closeCleanup = undefined;
  folderBoundsCache = null;
  folderBackdrop.classList.remove('backdrop-leaving');
  const wasOpening = launch.classList.contains('folder-opening');
  launch.classList.remove('folder-opening', 'folder-closing');
  if (!folderId && id) rootPage = currentPage;
  folderId = id;
  currentPage = id ? 0 : rootPage;
  if (id) {
    // 先把面板里的图标从本地读进缓存，动画期间不再替换图标，避免闪一下。
    await cacheIcons(folderEntries.get(id) ?? EMPTY_LIST);
  }
  renderGrid();
  if (id) {
    if (wasOpening) void folderShell.offsetWidth;
    launch.classList.add('folder-opening');
    openTimer = setTimeout(() => {
      launch.classList.remove('folder-opening');
      folderBoundsCache = null;
    }, 480);
    launch.focus({ preventScroll: true });
  } else {
    launch.focus();
  }
}

function closeFolder() {
  if (!folderId || launch.classList.contains('folder-closing')) return;
  clearTimeout(openTimer);
  if (prefersCalmMotion()) {
    folderId = undefined;
    currentPage = rootPage;
    launch.classList.remove('folder-closing', 'folder-opening');
    renderGrid();
    launch.focus({ preventScroll: true });
    return;
  }
  launch.classList.remove('folder-opening');
  launch.classList.add('folder-closing');
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    closeCleanup?.();
    closeCleanup = undefined;
    // 先在遮罩后面把主页面画好，等图标解码后再淡出遮罩，避免最后露白一帧。
    folderId = undefined;
    currentPage = rootPage;
    launch.classList.remove('folder-closing', 'folder-opening');
    renderGrid({ hideBackdrop: false });
    launch.focus({ preventScroll: true });
    requestAnimationFrame(() => requestAnimationFrame(() => {
      folderBackdrop.classList.add('backdrop-leaving');
      backdropTimer = setTimeout(() => {
        folderBackdrop.hidden = true;
        folderBackdrop.classList.remove('backdrop-leaving');
      }, 160);
    }));
  };
  // 等动画完整播完，避免计时器提前截断；动画被系统关闭时由回退计时器收尾。
  const onEnd = event => {
    if (event.target === folderShell) finish();
  };
  folderShell.addEventListener('animationend', onEnd);
  closeCleanup = () => {
    finished = true;
    folderShell.removeEventListener('animationend', onEnd);
    clearTimeout(closeTimer);
  };
  closeTimer = setTimeout(finish, 240);
}

function pageCount() {
  return Math.max(1, Math.ceil(scopedEntries().length / pageSize));
}

let pageAnimTimer;
function animatePage(direction) {
  if (prefersCalmMotion()) return;
  const hadAnim = grid.classList.contains('page-next') || grid.classList.contains('page-prev');
  grid.classList.remove('page-next', 'page-prev');
  if (hadAnim) void grid.offsetWidth;
  grid.classList.add(direction > 0 ? 'page-next' : 'page-prev');
  clearTimeout(pageAnimTimer);
  pageAnimTimer = setTimeout(() => grid.classList.remove('page-next', 'page-prev'), 280);
}

function goToPage(index) {
  const next = Math.max(0, Math.min(index, pageCount() - 1));
  if (next === currentPage) return;
  const direction = next > currentPage ? 1 : -1;
  currentPage = next;
  renderGrid();
  animatePage(direction);
}

function renderDots(count) {
  pagination.hidden = count === 1 || !prefs.showDots;
  if (pageDots.children.length !== count) {
    const fragment = document.createDocumentFragment();
    for (let index = 0; index < count; index++) {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'page-dot';
      dot.dataset.page = String(index);
      dot.setAttribute('aria-label', `第 ${index + 1} 页`);
      fragment.append(dot);
    }
    pageDots.replaceChildren(fragment);
  }
  const dots = pageDots.children;
  for (let index = 0; index < dots.length; index++) {
    const dot = dots[index];
    const active = index === currentPage;
    dot.classList.toggle('active', active);
    if (active) dot.setAttribute('aria-current', 'page');
    else dot.removeAttribute('aria-current');
  }
}

pageDots.addEventListener('click', event => {
  const dot = event.target.closest('.page-dot');
  if (!dot) return;
  goToPage(Number(dot.dataset.page));
});

// 只有点中图标本身才算点中磁贴；键盘触发的 click（detail 0）始终放行
const onIcon = event => Boolean(event.target.closest('.icon')) || event.detail === 0;

function openSettingsPanel() {
  import('./settings/settings.js')
    .then(({ openSettings }) => openSettings())
    .catch(error => { launchStatus.textContent = error.message; });
}

function handleTileClick(event) {
  const tile = event.target.closest('.tile');
  if (!tile) return;
  if (!onIcon(event)) {
    event.preventDefault();
    return;
  }
  const entry = entryById.get(tile.dataset.tile);
  if (!entry) return;
  if (entry.url) {
    if (!iconURLs.has(originOf(entry.url))) openWithIcon(event, entry);
  } else if (entry.folder) {
    openFolder(entry.id);
  } else {
    openSettingsPanel();
  }
}

grid.addEventListener('click', handleTileClick);
dock.addEventListener('click', handleTileClick);
dockSettings.addEventListener('click', event => {
  if (!onIcon(event)) return;
  openSettingsPanel();
});

function createTileItem(entry, openNewTab, uncached) {
  const item = document.createElement('li');
  const tile = document.createElement(entry.url ? 'a' : 'button');
  tile.className = 'tile';
  tile.dataset.tile = entry.id;
  tile.title = entry.name;
  tile.setAttribute('aria-label', entry.name);
  const icon = document.createElement('span');
  icon.className = 'icon';
  icon.setAttribute('aria-hidden', 'true');
  if (entry.url) {
    tile.href = entry.url;
    if (openNewTab) {
      tile.target = '_blank';
      tile.rel = 'noopener';
    }
    const origin = originOf(entry.url);
    icon.dataset.origin = origin;
    const cached = iconURLs.get(origin);
    if (cached) {
      showIcon(icon, cached);
    } else {
      icon.textContent = Array.from(entry.name)[0].toLocaleUpperCase();
      uncached.push({ icon, origin });
    }
  } else if (entry.folder) {
    tile.type = 'button';
    icon.classList.add('folder');
    for (const child of folderPreviews.get(entry.id) ?? EMPTY_LIST) {
      const mini = document.createElement('span');
      mini.className = 'icon mini';
      const origin = originOf(child.url);
      mini.dataset.origin = origin;
      const cached = iconURLs.get(origin);
      if (cached) {
        showIcon(mini, cached);
      } else {
        mini.textContent = Array.from(child.name)[0].toLocaleUpperCase();
        uncached.push({ icon: mini, origin });
      }
      icon.append(mini);
    }
  } else {
    tile.type = 'button';
    icon.classList.add('gear');
    icon.append(gearTemplate.content.cloneNode(true));
  }
  tile.draggable = false;
  const label = document.createElement('span');
  label.className = 'tile-name';
  label.textContent = entry.name;
  tile.append(icon, label);
  item.append(tile);
  return item;
}

function hydrateUncachedIcons(uncached, isStale) {
  if (!uncached.length) return;
  const missing = [...new Set(uncached.map(item => item.origin))];
  getAssets(missing).then(blobs => {
    if (isStale()) return;
    for (const { icon, origin } of uncached) {
      if (!icon.isConnected) continue;
      let url = iconURLs.get(origin);
      if (!url) {
        const blob = blobs.get(origin);
        if (!blob) continue;
        url = URL.createObjectURL(blob);
        iconURLs.set(origin, url);
      }
      showIcon(icon, url);
    }
  }).catch(() => {});
}

function renderDock() {
  dockGeneration++;
  const active = document.activeElement;
  const focusedInDock = Boolean(active?.closest?.('#dock'));
  const focusedId = focusedInDock ? active?.dataset?.tile : undefined;
  const focusedDockSettings = active === dockSettings;
  const uncached = [];
  const openNewTab = prefs.iconTarget === 'newtab';
  if (prefs.showDock) {
    const dockFragment = document.createDocumentFragment();
    for (const entry of dockEntries) {
      dockFragment.append(createTileItem(entry, openNewTab, uncached));
    }
    dock.replaceChildren(dockFragment);
    const hasDockItems = dockEntries.length > 0;
    dock.hidden = !hasDockItems;
    dockDivider.hidden = !hasDockItems;
  } else {
    dock.replaceChildren();
    dock.hidden = true;
    dockDivider.hidden = true;
  }
  if (focusedDockSettings && !prefs.showDock) {
    (grid.querySelector(`[data-tile="${CSS.escape(gear.id)}"]`) ?? launch).focus();
  } else if (focusedId) {
    const target = dock.querySelector(`[data-tile="${CSS.escape(focusedId)}"]`)
      ?? grid.querySelector(`[data-tile="${CSS.escape(focusedId)}"]`)
      ?? launch;
    target.focus();
  }
  const current = dockGeneration;
  hydrateUncachedIcons(uncached, () => current !== dockGeneration || !dock.isConnected);
}

function renderGrid({ hideBackdrop = true } = {}) {
  generation++;
  folderBoundsCache = null;
  const maybeFolder = folderId ? entryById.get(folderId) : undefined;
  const folder = maybeFolder?.folder ? maybeFolder : undefined;
  if (folderId && !folder) {
    folderId = undefined;
    currentPage = rootPage;
  }
  const scoped = scopedEntries();
  folderBar.hidden = !folder;
  folderBackdrop.hidden = !folder && hideBackdrop;
  folderName.value = folder?.name ?? '';
  launch.toggleAttribute('data-folder', Boolean(folder));
  const count = Math.max(1, Math.ceil(scoped.length / pageSize));
  currentPage = Math.max(0, Math.min(currentPage, count - 1));
  renderDots(count);
  const start = currentPage * pageSize;
  const end = Math.min(scoped.length, start + pageSize);
  const active = document.activeElement;
  const focusedInGrid = Boolean(active?.closest?.('#grid'));
  const focusedId = focusedInGrid ? active?.dataset?.tile : undefined;
  const uncached = [];
  const fragment = document.createDocumentFragment();
  const openNewTab = prefs.iconTarget === 'newtab';
  for (let i = start; i < end; i++) {
    fragment.append(createTileItem(scoped[i], openNewTab, uncached));
  }
  grid.replaceChildren(fragment);
  emptyHint.hidden = folder ? scoped.length !== 0 : entries.some(entry => entry.url || entry.folder);
  emptyHint.textContent = folder ? '这个文件夹是空的。可在空白处右键添加图标。' : '在空白处双指点按或右键，选择「添加图标」。键盘可按 Shift + F10。';
  if (focusedId) {
    const target = grid.querySelector(`[data-tile="${CSS.escape(focusedId)}"]`)
      ?? launch.querySelector(`[data-tile="${CSS.escape(focusedId)}"]`)
      ?? launch;
    target.focus();
  }
  const current = generation;
  hydrateUncachedIcons(uncached, () => current !== generation || !grid.isConnected);
}

function menuIcon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'ui-icon');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', `../../assets/icons.svg#${name}`);
  svg.append(use);
  return svg;
}

function action(label, name, run, disabled = false, icon) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  if (icon) button.prepend(menuIcon(icon));
  button.setAttribute('aria-label', `${label}：${name}`);
  button.disabled = disabled;
  button.onclick = async () => {
    launcherMenu.hidePopover();
    const tileId = menuTile?.dataset.tile;
    const primary = menuTileInDock ? dock : grid;
    const focusTarget = tileId
      ? (primary.querySelector(`[data-tile="${CSS.escape(tileId)}"]`)
        ?? launch.querySelector(`[data-tile="${CSS.escape(tileId)}"]`)
        ?? launch)
      : launch;
    focusTarget.focus();
    launchStatus.textContent = '';
    try {
      await run();
    } catch (error) {
      launchStatus.textContent = error.message || '操作失败，请重试。';
    }
  };
  return button;
}

async function move(id, target, after) {
  await changeEntries(list => reorderIcons(list, id, target, after));
  const nextPage = Math.floor(scopedEntries().findIndex(entry => entry.id === id) / pageSize);
  if (nextPage >= 0 && nextPage !== currentPage) {
    currentPage = nextPage;
    renderGrid();
    grid.querySelector(`[data-tile="${CSS.escape(id)}"]`)?.focus();
  }
}

function iconActions(tile) {
  const entry = entryById.get(tile.dataset.tile);
  if (!entry) return [];
  const buttons = [];
  let destructiveAction;
  if (entry.url) {
    buttons.push(
      action('编辑图标', entry.name, () => openEditor(entry), false, 'pencil'),
      action('获取图标', entry.name, () => getIcon(entry), false, 'refresh')
    );
    destructiveAction = action('删除图标', entry.name, async () => {
      if (!await askAction({
        title: `删除「${entry.name}」？`, message: '只移除启动台里的快捷入口。',
        accept: '删除图标', icon: tile.querySelector('.icon'), destructive: true
      })) return;
      await changeEntries(list => list.filter(item => item.id !== entry.id), new URL(entry.url).origin);
      launch.focus();
    }, false, 'trash');
    if (entry.folderId) {
      buttons.push(action('移出文件夹', entry.name, () => changeEntries(items => moveOutOfFolder(items, entry.id, entry.folderId)), false, 'move-out'));
    }
  } else if (entry.folder) {
    buttons.push(action('添加图标', entry.name, () => openEditor(undefined, entry.id), false, 'plus'));
    buttons.push(action('重命名文件夹', entry.name, async () => {
      if (folderId === entry.id) byId('folder-name').focus();
      else {
        await openFolder(entry.id);
        byId('folder-name').focus();
      }
    }, false, 'pencil'));
    destructiveAction = action('解散文件夹', entry.name, async () => {
      if (!await askAction({
        title: `解散「${entry.name}」？`, message: '文件夹中的图标会移回启动台，不会被删除。',
        accept: '解散文件夹', icon: tile.querySelector('.icon'), destructive: true
      })) return;
      await changeEntries(items => items.filter(item => item.id !== entry.id).map(item =>
        item.folderId === entry.id ? withoutFolder(item) : item));
      launch.focus();
    }, false, 'trash');
  }
  if (prefs.showDock) {
    if (dockIdSet.has(entry.id)) {
      buttons.push(action('移出 Dock', entry.name, () => changeDockIds(ids => unpinFromDock(ids, entry.id)), false, 'dock-out'));
    } else {
      buttons.push(action('固定到 Dock', entry.name, () => changeDockIds(ids => pinToDock(ids, entry.id)), false, 'dock-in'));
    }
  }
  if (destructiveAction) {
    const divider = document.createElement('hr');
    divider.className = 'menu-divider';
    destructiveAction.classList.add('destructive');
    buttons.push(divider, destructiveAction);
  }
  return buttons;
}

let menuTile;
let menuTileInDock = false;

function openLauncherMenu(x, y, tile) {
  menuTile = tile;
  menuTileInDock = Boolean(tile?.closest?.('#dock'));
  const buttons = tile ? iconActions(tile) : [action('添加图标', '启动台', () => openEditor(), false, 'plus')];
  if (!buttons.length) {
    launcherMenu.hidePopover();
    return;
  }
  launcherMenu.replaceChildren(...buttons);
  if (!launcherMenu.matches(':popover-open')) launcherMenu.showPopover();
  launcherMenu.style.left = `${Math.max(0, Math.min(x, innerWidth - launcherMenu.offsetWidth - 4))}px`;
  launcherMenu.style.top = `${Math.max(0, Math.min(y, innerHeight - launcherMenu.offsetHeight - 4))}px`;
  buttons[0].focus();
}
launch.addEventListener('contextmenu', event => {
  event.preventDefault();
  openLauncherMenu(event.clientX, event.clientY, event.target.closest('.icon')?.closest('.tile') ?? null);
});
launch.addEventListener('keydown', event => {
  if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
  event.preventDefault();
  const bounds = event.target.getBoundingClientRect();
  openLauncherMenu(Math.max(12, bounds.left), Math.max(12, bounds.top), event.target.closest('.tile'));
});
function turnPage(delta) {
  goToPage(currentPage + delta);
}

function crossPage(id, direction) {
  const list = scopedEntries();
  const count = Math.max(1, Math.ceil(list.length / pageSize));
  const targetPage = currentPage + direction;
  if (targetPage < 0 || targetPage >= count) return Promise.resolve(false);
  const target = list[targetPage * pageSize];
  if (!target || target.id === id) return Promise.resolve(false);
  goToPage(targetPage);
  return new Promise(resolve => {
    // 先翻到目标页，稍等再把图标放进去，避免一跨页就顶掉原有图标。
    setTimeout(() => {
      move(id, target.id, direction > 0).then(() => resolve(true), () => resolve(false));
    }, 650);
  });
}

let wheelTotal = 0;
let wheelTimer;
let wheelLocked = false;
launch.addEventListener('wheel', event => {
  if (event.ctrlKey || Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
  if (event.target.closest?.('#dock') && dock.scrollWidth > dock.clientWidth) return;
  if (pageCount() < 2) return;
  event.preventDefault();
  if (wheelLocked) return;
  wheelTotal += event.deltaX;
  clearTimeout(wheelTimer);
  wheelTimer = setTimeout(() => { wheelTotal = 0; }, 180);
  if (Math.abs(wheelTotal) < 70) return;
  turnPage(wheelTotal > 0 ? 1 : -1);
  wheelTotal = 0;
  wheelLocked = true;
  setTimeout(() => { wheelLocked = false; }, 320);
}, { passive: false });

document.addEventListener('keydown', event => {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  if (event.target.closest?.('input, textarea, [contenteditable="true"]')) return;
  if (pageCount() < 2) return;
  event.preventDefault();
  turnPage(event.key === 'ArrowRight' ? 1 : -1);
});

let customEngines = [];
let searchEngines = { ...BUILT_IN_ENGINES };
let searchEngine = 'google';
const engineButton = byId('engine-button');
const searchForm = byId('search-form');
const searchInput = byId('search-input');

function rebuildEngines() {
  searchEngines = { ...BUILT_IN_ENGINES };
  for (const engine of customEngines) {
    if (!engine || typeof engine.id !== 'string' || typeof engine.name !== 'string' || !usableTemplate(engine.template)) continue;
    searchEngines[engine.id] = {
      name: engine.name,
      url: query => engine.template.replaceAll('{q}', encodeURIComponent(query))
    };
  }
  if (!searchEngines[searchEngine]) searchEngine = 'google';
}

function renderEngineMark(engine) {
  const mark = document.createElement('span');
  mark.id = 'engine-mark';
  mark.setAttribute('aria-hidden', 'true');
  mark.textContent = Array.from(engine.mark ?? engine.name)[0]?.toLocaleUpperCase() ?? '?';
  engineButton.replaceChildren(mark);
}

let renderedEngineSignature = '';
function renderSearchEngine() {
  const id = searchEngines[searchEngine] ? searchEngine : 'google';
  const engine = searchEngines[id];
  const signature = `${id}|${engine.name}|${engine.icon ?? ''}`;
  if (signature === renderedEngineSignature) return;
  renderedEngineSignature = signature;
  engineButton.dataset.engine = id;
  engineButton.title = `切换搜索引擎（当前 ${engine.name}）`;
  engineButton.setAttribute('aria-label', `切换搜索引擎，当前 ${engine.name}`);
  if (!engine.icon) {
    renderEngineMark(engine);
    return;
  }
  const icon = new Image();
  icon.alt = '';
  icon.decoding = 'async';
  if (engine.icon.endsWith('.svg')) icon.classList.add('mono');
  icon.onerror = () => renderEngineMark(engine);
  icon.src = engine.icon;
  engineButton.replaceChildren(icon);
}
engineButton.onclick = async () => {
  const keys = Object.keys(searchEngines);
  searchEngine = keys[(keys.indexOf(searchEngine) + 1) % keys.length];
  renderSearchEngine();
  searchInput.focus();
  try {
    await chrome.storage.local.set({ searchEngine });
  } catch {
    launchStatus.textContent = '搜索引擎未保存，请重试。';
  }
};
searchForm.onsubmit = event => {
  event.preventDefault();
  const query = searchInput.value.trim();
  if (!query) return;
  const target = (searchEngines[searchEngine] ?? searchEngines.google).url(query);
  if (prefs.searchTarget === 'newtab') {
    const link = document.createElement('a');
    link.href = target;
    link.target = '_blank';
    link.rel = 'noopener';
    document.body.append(link);
    link.click();
    link.remove();
  } else {
    location.assign(target);
  }
};

folderBackdrop.onclick = () => {
  if (folderId) closeFolder();
};
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && folderId && !document.querySelector('dialog[open]')) {
    event.preventDefault();
    closeFolder();
  }
});
async function saveFolderName(id, name) {
  await changeEntries(items => items.map(item => item.id === id ? { ...item, name } : item));
}

folderName.addEventListener('focus', () => {
  setTimeout(() => folderName.select(), 0);
});
folderName.addEventListener('keydown', event => {
  if (event.key === 'Enter') {
    event.preventDefault();
    folderName.blur();
  } else if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    const folder = folderId ? entryById.get(folderId) : undefined;
    folderName.value = folder?.folder ? folder.name : '';
    folderName.blur();
  }
});
folderName.addEventListener('change', async () => {
  const folder = folderId ? entryById.get(folderId) : undefined;
  if (!folder?.folder) return;
  const name = folderName.value.trim().slice(0, 120);
  if (!name) {
    folderName.value = folder.name;
    return;
  }
  if (name === folder.name) return;
  try {
    await saveFolderName(folder.id, name);
  } catch (error) {
    folderName.value = folder.name;
    launchStatus.textContent = error.message || '名称未保存，请重试。';
  }
});
let editorReady;
function openEditor(entry, parent) {
  editorReady ??= import('./editor/editor.js')
    .then(({ createEditor }) => createEditor({
      getEntries: () => entries,
      getFolderId: () => folderId,
      changeEntries,
      getIcon,
      launchStatus
    }))
    .catch(error => {
      editorReady = undefined;
      throw error;
    });
  return editorReady.then(open => open(entry, parent));
}

function getIcon(entry, access, reuseCached) {
  return fetchIcon(entry, {
    access,
    reuseCached,
    onSaved: (origin, blob) => {
      if (blob) setIconBlob(origin, blob);
      else refreshIconOrigin(origin);
    },
    onStatus: text => { launchStatus.textContent = text; }
  });
}

// 点开没有图标的入口时先补一次，最多等 2.5 秒再跳转
async function openWithIcon(event, entry) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
  if (!onIcon(event)) return;
  if (iconURLs.has(originOf(entry.url))) return;
  event.preventDefault();
  const url = entry.url;
  if (prefs.iconTarget === 'newtab') {
    // 同步打开，避免 await 之后丢失用户手势被拦截；图标在后台补。
    window.open(url, '_blank', 'noopener');
    fetchIcon(entry, {
      access: hasIconAccess(),
      reuseCached: true,
      onStatus() {},
      onSaved: (origin, blob) => {
        if (blob) setIconBlob(origin, blob);
        else refreshIconOrigin(origin);
      }
    }).catch(() => {});
    return;
  }
  await Promise.race([
    fetchIcon(entry, { access: hasIconAccess(), reuseCached: true, onStatus() {}, onSaved() {} }).catch(() => {}),
    new Promise(resolve => setTimeout(resolve, 2500))
  ]);
  location.href = url;
}

let autoFetching = false;
async function ensureIcons() {
  if (autoFetching) return;
  autoFetching = true;
  try {
    const { autoIcons, iconsRefresh, autoIconsEvery, iconAutoFetchAt } = await chrome.storage.local.get([
      'autoIcons', 'iconsRefresh', 'autoIconsEvery', 'iconAutoFetchAt'
    ]);
    if (iconsRefresh) await chrome.storage.local.remove('iconsRefresh');
    if (autoIcons !== true && !iconsRefresh) return;
    if (!await hasIconAccess()) return;
    const existing = await getAssetKeys();
    const seen = new Set();
    const missing = [];
    for (const entry of entries) {
      if (!entry.url) continue;
      const origin = originOf(entry.url);
      if (seen.has(origin)) continue;
      seen.add(origin);
      if (!existing.has(origin)) missing.push(entry);
    }
    if (!missing.length) return;
    // 缺图标时随机等 1–360 秒再取，避开打开标签页时的网络高峰；导入后立即取
    if (!iconsRefresh) {
      const gap = autoIconsEvery === 'hour' ? 3600000 : autoIconsEvery === 'day' ? 86400000 : 0;
      if (gap && Date.now() - (iconAutoFetchAt ?? 0) < gap) return;
      await chrome.storage.local.set({ iconAutoFetchAt: Date.now() });
      await new Promise(resolve => setTimeout(resolve, 1000 + Math.random() * 359000));
    }
    const { iconQuality, iconService } = await chrome.storage.local.get(['iconQuality', 'iconService']);
    const quality = Number(iconQuality);
    const targetSize = [128, 256, 512].includes(quality) ? quality : 256;
    const allowService = iconService !== false;
    const access = Promise.resolve(true);
    let cursor = 0;
    const worker = async () => {
      while (cursor < missing.length) {
        const entry = missing[cursor++];
        try {
          await fetchIcon(entry, {
            access,
            reuseCached: true,
            targetSize,
            allowService,
            onStatus() {},
            onSaved(origin, blob) {
              if (origin && blob) setIconBlob(origin, blob);
            }
          });
        } catch {
          continue;
        }
      }
    };
    const concurrency = Math.min(3, missing.length);
    await Promise.all(Array.from({ length: concurrency }, worker));
  } catch {
    // 自动补图失败时保留名称首字，手动点「获取图标」仍可重试。
  } finally {
    autoFetching = false;
  }
}

function settleTile(id, point, inDock = false) {
  if (!point || prefersCalmMotion()) return;
  const container = inDock ? dock : grid;
  const tile = container.querySelector(`[data-tile="${CSS.escape(id)}"]`);
  const icon = tile?.querySelector('.icon');
  if (!icon) return;
  const box = icon.getBoundingClientRect();
  const x = point.x - (box.left + box.width / 2);
  const y = point.y - (box.top + box.height / 2);
  icon.animate?.(
    [{ transform: `translate(${x}px, ${y}px) scale(.92)`, opacity: .4 }, { transform: 'none', opacity: 1 }],
    { duration: 340, easing: 'cubic-bezier(.2, .8, .3, 1)' }
  );
}

bindDrag(grid, {
  dock,
  dockShell,
  canDock: () => prefs.showDock,
  pinToDock: (id, target, after) => changeDockIds(ids => pinToDock(ids, id, target, after)),
  unpinFromDock: id => changeDockIds(ids => unpinFromDock(ids, id)),
  reorderDock: (id, target, after) => changeDockIds(ids => reorderDock(ids, id, target, after)),
  locked: () => prefs.lockLayout,
  folderOf: id => entryById.get(id)?.folderId ?? null,
  settle: settleTile,
  canGroup(sourceId, targetId) {
    if (folderId) return false;
    const source = entryById.get(sourceId);
    const target = entryById.get(targetId);
    return Boolean(source?.url && (target?.url || target?.folder));
  },
  move,
  group: (source, target) => changeEntries(list => groupIcons(list, source, target)),
  folderExit: folderBackdrop,
  refresh: () => {
    renderGrid();
    renderDock();
  },
  isInFolder: () => Boolean(folderId),
  shouldExitFolder(x, y) {
    if (!folderId) return false;
    const opening = launch.classList.contains('folder-opening');
    if (opening) folderBoundsCache = null;
    const bounds = opening
      ? { shell: folderShell.getBoundingClientRect(), bar: folderBar.getBoundingClientRect() }
      : (folderBoundsCache?.id === folderId ? folderBoundsCache : (folderBoundsCache = {
          id: folderId,
          shell: folderShell.getBoundingClientRect(),
          bar: folderBar.getBoundingClientRect()
        }));
    const pad = 14;
    const inside = rect => x >= rect.left - pad && x <= rect.right + pad && y >= rect.top - pad && y <= rect.bottom + pad;
    return !inside(bounds.shell) && !inside(bounds.bar);
  },
  exitFolder() {
    if (!folderId) return false;
    folderBoundsCache = null;
    const finish = () => {
      folderId = undefined;
      currentPage = rootPage;
      renderGrid();
      return true;
    };
    if (prefersCalmMotion()) {
      return Promise.resolve(finish());
    }
    launch.classList.add('folder-closing');
    folderBackdrop.classList.add('backdrop-leaving');
    return new Promise(resolve => {
      setTimeout(() => {
        launch.classList.remove('folder-closing');
        folderBackdrop.classList.remove('backdrop-leaving');
        resolve(finish());
      }, 200);
    });
  },
  isFolder: id => Boolean(entryById.get(id)?.folder),
  moveOutRelative: (id, target, after) => changeEntries(list => moveOutRelativeToList(list, id, target, after)),
  moveOutInto: (id, folder) => changeEntries(list => moveOutIntoList(list, id, folder)),
  moveOutToEnd: id => changeEntries(list => moveOutToEndList(list, id)),
  crossPage,
  pageSize: () => pageSize,
  flipPage(direction) {
    const before = currentPage;
    turnPage(direction);
    return currentPage !== before;
  },
  async moveOut(id, point) {
    const parent = folderId;
    folderBoundsCache = null;
    const entry = entryById.get(id);
    if (entry?.url) await cacheIcons([entry]);
    await changeEntries(list => moveOutOfFolder(list, id, parent));
    const index = rootEntries.findIndex(item => item.id === id);
    if (index >= 0) rootPage = Math.floor(index / pageSize);
    openFolder();
    grid.querySelector(`[data-tile="${CSS.escape(id)}"]`)?.focus();
    settleTile(id, point);
  },
  onError: () => { launchStatus.textContent = '图标位置未保存，请重试。'; }
});
iconChanges.onmessage = event => {
  refreshIconOrigin(event.data);
};
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  let nextEntries = entries;
  let nextDockIds = dockIds;
  let entriesChanged = false;
  let dockChanged = false;
  if (changes.entries) {
    if (ownEntriesWrite > 0) ownEntriesWrite--;
    else {
      nextEntries = changes.entries.newValue ?? [gear];
      entriesChanged = true;
    }
  }
  if (changes.dockIds) {
    if (ownDockWrite > 0) ownDockWrite--;
    else {
      nextDockIds = Array.isArray(changes.dockIds.newValue) ? changes.dockIds.newValue : [];
      dockChanged = true;
    }
  }
  if (entriesChanged) showEntries(nextEntries, nextDockIds);
  else if (dockChanged) showDock(nextDockIds);
  if (changes.showNames) {
    applyNames(changes.showNames.newValue);
    folderBoundsCache = null;
  }
  if (changes.searchEngine && searchEngines[changes.searchEngine.newValue]) {
    searchEngine = changes.searchEngine.newValue;
    renderSearchEngine();
  }
  if (changes.customEngines) {
    customEngines = Array.isArray(changes.customEngines.newValue) ? changes.customEngines.newValue : [];
    rebuildEngines();
    renderSearchEngine();
  }
  if (changes.iconsRefresh?.newValue) ensureIcons();
  if (changes.iconsResetAt) refreshIconOrigin('reset');
  if (PREF_KEYS.some(key => changes[key])) {
    folderBoundsCache = null;
    if (!prefsHydrated) {
      for (const key of PREF_KEYS) {
        if (changes[key]) pendingPrefChanges[key] = changes[key].newValue;
      }
    } else {
      const merged = { ...prefs };
      for (const key of PREF_KEYS) {
        if (changes[key]) merged[key] = changes[key].newValue;
      }
      prefs = readPrefs(merged);
      applyPrefs(prefs);
      const nextSize = pageSizeFor(prefs);
      if (nextSize !== pageSize) {
        pageSize = nextSize;
        currentPage = 0;
        showEntries(entries);
      } else if (changes.showDock) {
        showEntries(entries);
      } else if (changes.iconTarget) {
        renderGrid();
        renderDock();
      } else if (changes.showDots) {
        renderDots(pageCount());
      }
    }
  }
});
window.addEventListener('pagehide', event => {
  if (!event.persisted) resetIconURLs();
});
chrome.storage.local.get(['entries', 'dockIds', 'showNames', 'searchEngine', 'customEngines', ...PREF_KEYS]).then(async saved => {
  prefs = readPrefs({ ...saved, ...pendingPrefChanges });
  prefsHydrated = true;
  applyPrefs(prefs);
  pageSize = pageSizeFor(prefs);
  applyNames(saved.showNames);
  customEngines = Array.isArray(saved.customEngines) ? saved.customEngines : [];
  rebuildEngines();
  if (searchEngines[saved.searchEngine]) searchEngine = saved.searchEngine;
  renderSearchEngine();
  const stored = await ensureEntries(saved.entries);
  const migrated = migrateDockData(stored, saved.dockIds);
  const cleaned = collapseSmallFolders(migrated.entries);
  setEntries(cleaned, migrated.dockIds);
  await cacheIcons([...rootEntries.slice(0, pageSize), ...dockEntries]);
  renderGrid();
  renderDock();
  if (prefs.focusSearch && !prefs.hideSearch) searchInput.focus();
  if (cleaned !== stored || migrated.migrated) {
    navigator.locks.request('launch-tab-entries', async () => {
      const current = await chrome.storage.local.get(['entries', 'dockIds']);
      const baseEntries = await ensureEntries(current.entries);
      const mig = migrateDockData(baseEntries, current.dockIds);
      const nextEntries = collapseSmallFolders(mig.entries);
      const nextDockIds = sanitizeDockIds(mig.dockIds, nextEntries);
      const entriesChanged = nextEntries !== baseEntries;
      const dockChanged = Array.isArray(current.dockIds)
        ? (nextDockIds.length !== current.dockIds.length || nextDockIds.some((id, i) => id !== current.dockIds[i]))
        : nextDockIds.length > 0;
      const payload = {};
      if (entriesChanged) {
        payload.entries = nextEntries;
        ownEntriesWrite++;
      }
      if (dockChanged) {
        payload.dockIds = nextDockIds;
        ownDockWrite++;
      }
      if (Object.keys(payload).length) {
        try {
          await chrome.storage.local.set(payload);
        } catch (error) {
          if ('entries' in payload) ownEntriesWrite--;
          if ('dockIds' in payload) ownDockWrite--;
          throw error;
        }
      }
      showEntries(nextEntries, nextDockIds);
    }).catch(() => {
      launchStatus.textContent = '文件夹整理未保存，请重新打开新标签页。';
    });
  }
  scheduleIdle(() => {
    cacheIcons(entries).catch(() => {});
  });
  setTimeout(ensureIcons, 1200);
}).catch(() => {
  byId('load-error').textContent = '未能读取入口，请重新打开新标签页。';
});
