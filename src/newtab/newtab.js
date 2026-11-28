import { askAction } from './dialog.js';
import { assetStore, gear, includesOrigin, readEntries } from './storage.js';
import { fetchIcon, hasIconAccess, iconChanges } from './icons.js';
import {
  bindDrag,
  collapseSmallFolders,
  groupIcons,
  moveOutInto as moveOutIntoList,
  moveOutOfFolder,
  moveOutRelative as moveOutRelativeToList,
  moveOutToEnd as moveOutToEndList,
  reorderIcons,
  withoutFolder
} from './ordering.js';
import { createEditor } from './editor/editor.js';
import { applyNames, openSettings } from './settings/settings.js';
import { DEFAULT_PREFS, applyPrefs, pageSizeFor, readPrefs } from './prefs.js';

const byId = id => document.getElementById(id);
const grid = byId('grid');
const launch = byId('launch');
const launchStatus = byId('launch-status');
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
const colorScheme = window.matchMedia?.('(prefers-color-scheme: light)');
colorScheme?.addEventListener?.('change', () => {
  if (prefs.theme === 'system') applyPrefs(prefs);
});
let currentPage = 0;
let rootPage = 0;
let folderId;
let entries = [gear];
let generation = 0;
const iconURLs = new Map();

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

async function changeEntries(update, oldOrigin) {
  await navigator.locks.request('launch-tab-entries', async () => {
    const previous = await readEntries();
    const next = collapseSmallFolders(update(previous));
    if (next !== previous) await chrome.storage.local.set({ entries: next });
    showEntries(next);
    if (oldOrigin && !includesOrigin(next, oldOrigin)) {
      try {
        await assetStore('readwrite', store => store.delete(oldOrigin));
      } catch {
        launchStatus.textContent = '入口已保存，但旧图标缓存未清除。';
      }
    }
  });
}

function showEntries(next) {
  entries = next;
  renderGrid();
}

const iconsInView = new IntersectionObserver(changes => {
  for (const { target, isIntersecting } of changes) {
    if (!isIntersecting) continue;
    iconsInView.unobserve(target);
    const origin = target.dataset.origin;
    const cached = iconURLs.get(origin);
    if (cached) {
      showIcon(target, cached);
      continue;
    }
    const current = generation;
    assetStore('readonly', store => store.get(origin)).then(blob => {
      if (!blob || current !== generation || !target.isConnected) return;
      let url = iconURLs.get(origin);
      if (!url) {
        url = URL.createObjectURL(blob);
        iconURLs.set(origin, url);
      }
      showIcon(target, url);
    }).catch(() => {});
  }
});

function scopedEntries() {
  return entries.filter(entry => entry.folderId === folderId);
}

async function cacheIcons(list) {
  const origins = [...new Set(list.filter(entry => entry.url).map(entry => new URL(entry.url).origin))];
  await Promise.all(origins.map(async origin => {
    if (iconURLs.has(origin)) return;
    const blob = await assetStore('readonly', store => store.get(origin)).catch(() => null);
    if (blob) iconURLs.set(origin, URL.createObjectURL(blob));
  }));
}

let closeTimer;
let closeCleanup;
let backdropTimer;
async function openFolder(id) {
  clearTimeout(closeTimer);
  clearTimeout(backdropTimer);
  closeCleanup?.();
  closeCleanup = undefined;
  const backdrop = byId('folder-backdrop');
  backdrop.classList.remove('backdrop-leaving');
  launch.classList.remove('folder-opening', 'folder-closing');
  if (!folderId && id) rootPage = currentPage;
  folderId = id;
  currentPage = id ? 0 : rootPage;
  if (id) {
    // 先把面板里的图标从本地读进缓存，动画期间不再替换图标，避免闪一下。
    await cacheIcons(entries.filter(entry => entry.folderId === id));
  }
  renderGrid();
  if (id) {
    void byId('folder-shell').offsetWidth;
    launch.classList.add('folder-opening');
    setTimeout(() => launch.classList.remove('folder-opening'), 480);
    launch.focus({ preventScroll: true });
  } else {
    launch.focus();
  }
}

function closeFolder() {
  if (!folderId || launch.classList.contains('folder-closing')) return;
  launch.classList.remove('folder-opening');
  launch.classList.add('folder-closing');
  const shell = byId('folder-shell');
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
    launch.focus();
    const backdrop = byId('folder-backdrop');
    requestAnimationFrame(() => requestAnimationFrame(() => {
      backdrop.classList.add('backdrop-leaving');
      backdropTimer = setTimeout(() => {
        backdrop.hidden = true;
        backdrop.classList.remove('backdrop-leaving');
      }, 220);
    }));
  };
  // 等动画完整播完，避免计时器提前截断；动画被系统关闭时由回退计时器收尾。
  const onEnd = event => {
    if (event.target === shell) finish();
  };
  shell.addEventListener('animationend', onEnd);
  closeCleanup = () => {
    finished = true;
    shell.removeEventListener('animationend', onEnd);
    clearTimeout(closeTimer);
  };
  closeTimer = setTimeout(finish, 400);
}

function pageCount() {
  return Math.max(1, Math.ceil(scopedEntries().length / pageSize));
}

let pageAnimTimer;
function animatePage(direction) {
  grid.classList.remove('page-next', 'page-prev');
  void grid.offsetWidth;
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
  byId('pagination').hidden = count === 1 || !prefs.showDots;
  const dots = byId('page-dots');
  if (dots.children.length !== count) {
    dots.replaceChildren(...Array.from({ length: count }, (_, index) => {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'page-dot';
      dot.onclick = () => goToPage(index);
      return dot;
    }));
  }
  [...dots.children].forEach((dot, index) => {
    dot.classList.toggle('active', index === currentPage);
    dot.setAttribute('aria-label', `第 ${index + 1} 页`);
    if (index === currentPage) dot.setAttribute('aria-current', 'page');
    else dot.removeAttribute('aria-current');
  });
}

function visibleEntries() {
  const list = scopedEntries();
  const count = pageCount();
  currentPage = Math.max(0, Math.min(currentPage, count - 1));
  renderDots(count);
  return list.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
}

// 只有点中图标本身才算点中磁贴；键盘触发的 click（detail 0）始终放行
const onIcon = event => Boolean(event.target.closest('.icon')) || event.detail === 0;

function renderGrid({ hideBackdrop = true } = {}) {
  generation++;
  iconsInView.disconnect();
  const folder = entries.find(entry => entry.id === folderId && entry.folder);
  if (folderId && !folder) {
    folderId = undefined;
    currentPage = rootPage;
  }
  byId('folder-bar').hidden = !folder;
  byId('folder-backdrop').hidden = !folder && hideBackdrop;
  if (folder) {
    const count = scopedEntries().length;
    grid.style.setProperty('--folder-cols', Math.max(1, Math.min(prefs.gridCols, count)));
  }
  byId('folder-name').value = folder?.name ?? '';
  launch.toggleAttribute('data-folder', Boolean(folder));
  const focused = document.activeElement?.dataset.tile;
  grid.replaceChildren(...visibleEntries().map(entry => {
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
      if (prefs.iconTarget === 'newtab') {
        tile.target = '_blank';
        tile.rel = 'noopener';
      }
      tile.addEventListener('click', event => {
        if (!onIcon(event)) event.preventDefault();
      });
      const origin = new URL(entry.url).origin;
      icon.dataset.origin = origin;
      const cached = iconURLs.get(origin);
      if (cached) {
        const image = new Image();
        image.alt = '';
        image.decoding = 'async';
        image.src = cached;
        icon.append(image);
      } else {
        icon.textContent = Array.from(entry.name)[0].toLocaleUpperCase();
        tile.addEventListener('click', event => openWithIcon(event, entry));
      }
    } else if (entry.folder) {
      tile.type = 'button';
      tile.onclick = event => { if (onIcon(event)) openFolder(entry.id); };
      icon.classList.add('folder');
      for (const child of entries.filter(item => item.folderId === entry.id).slice(0, 9)) {
        const mini = document.createElement('span');
        mini.className = 'icon mini';
        const origin = new URL(child.url).origin;
        mini.dataset.origin = origin;
        const cached = iconURLs.get(origin);
        if (cached) {
          const image = new Image();
          image.alt = '';
          image.src = cached;
          mini.append(image);
        } else {
          mini.textContent = Array.from(child.name)[0].toLocaleUpperCase();
        }
        icon.append(mini);
      }
    } else {
      tile.type = 'button';
      tile.onclick = event => {
        if (onIcon(event)) openSettings().catch(error => { launchStatus.textContent = error.message; });
      };
      icon.classList.add('gear');
      icon.append(byId('gear').content.cloneNode(true));
    }
    tile.draggable = false;
    const label = document.createElement('span');
    label.className = 'tile-name';
    label.textContent = entry.name;
    tile.append(icon, label);
    item.append(tile);
    return item;
  }));
  const empty = byId('empty');
  empty.hidden = folder ? scopedEntries().length !== 0 : scopedEntries().length !== 1;
  empty.textContent = folder ? '这个文件夹是空的。可在空白处右键添加图标。' : '在空白处双指点按或右键，选择「添加图标」。键盘可按 Shift + F10。';
  if (focused) grid.querySelector(`[data-tile="${CSS.escape(focused)}"]`)?.focus();
  const current = generation;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (current !== generation || byId('launch').hidden) return;
    for (const icon of grid.querySelectorAll('[data-origin]')) iconsInView.observe(icon);
  }));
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
    (grid.querySelector(`[data-tile="${CSS.escape(menuTile?.dataset.tile ?? '')}"]`) ?? launch).focus();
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

function iconActions(tile) {  const list = scopedEntries();
  const index = list.findIndex(entry => entry.id === tile.dataset.tile);
  if (index < 0) return [];
  const entry = list[index];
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
  if (index > 0) {
    const previous = list[index - 1].id;
    buttons.push(action('前移', entry.name, () => move(entry.id, previous, false), false, 'chevron-left'));
  }
  if (index < list.length - 1) {
    const next = list[index + 1].id;
    buttons.push(action('后移', entry.name, () => move(entry.id, next, true), false, 'chevron-right'));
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

function openLauncherMenu(x, y, tile) {
  menuTile = tile;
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

const builtInEngines = {
  google: { name: 'Google', icon: '../../assets/engines/google.svg', url: query => `https://www.google.com/search?q=${encodeURIComponent(query)}` },
  bing: { name: 'Bing', icon: '../../assets/engines/bing.png', url: query => `https://www.bing.com/search?q=${encodeURIComponent(query)}` },
  duckduckgo: { name: 'DuckDuckGo', icon: '../../assets/engines/duckduckgo.svg', url: query => `https://duckduckgo.com/?q=${encodeURIComponent(query)}` },
  baidu: { name: '百度', icon: '../../assets/engines/baidu.svg', url: query => `https://www.baidu.com/s?wd=${encodeURIComponent(query)}` }
};
let customEngines = [];
let searchEngines = { ...builtInEngines };
let searchEngine = 'google';
const engineButton = byId('engine-button');
const searchForm = byId('search-form');
const searchInput = byId('search-input');

function usableTemplate(template) {
  if (typeof template !== 'string' || !template.includes('{q}')) return false;
  try {
    const url = new URL(template.replaceAll('{q}', 'test'));
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

function rebuildEngines() {
  searchEngines = { ...builtInEngines };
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

function renderSearchEngine() {
  const engine = searchEngines[searchEngine] ?? searchEngines.google;
  engineButton.dataset.engine = searchEngines[searchEngine] ? searchEngine : 'google';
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
renderSearchEngine();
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

byId('folder-backdrop').onclick = () => {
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

const folderName = byId('folder-name');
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
    const folder = entries.find(entry => entry.id === folderId && entry.folder);
    folderName.value = folder?.name ?? '';
    folderName.blur();
  }
});
folderName.addEventListener('change', async () => {
  const folder = entries.find(entry => entry.id === folderId && entry.folder);
  if (!folder) return;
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
const openEditor = createEditor({ getEntries: () => entries, getFolderId: () => folderId, changeEntries, getIcon, launchStatus });

function getIcon(entry, access, reuseCached) {
  return fetchIcon(entry, {
    access,
    reuseCached,
    onSaved: () => { resetIconURLs(); renderGrid(); },
    onStatus: text => { launchStatus.textContent = text; }
  });
}

// 点开没有图标的入口时先补一次，最多等 2.5 秒再跳转
async function openWithIcon(event, entry) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
  if (!onIcon(event)) return;
  event.preventDefault();
  const url = entry.url;
  if (prefs.iconTarget === 'newtab') {
    // 同步打开，避免 await 之后丢失用户手势被拦截；图标在后台补。
    window.open(url, '_blank', 'noopener');
    fetchIcon(entry, { access: hasIconAccess(), reuseCached: true, onStatus() {}, onSaved: () => { resetIconURLs(); renderGrid(); } })
      .catch(() => {});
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
    const { autoIcons, iconsRefresh, autoIconsEvery, iconAutoFetchAt } = await chrome.storage.local.get(['autoIcons', 'iconsRefresh', 'autoIconsEvery', 'iconAutoFetchAt']);
    if (iconsRefresh) await chrome.storage.local.remove('iconsRefresh');
    if (autoIcons !== true && !iconsRefresh) return;
    if (!await hasIconAccess()) return;
    const seen = new Set();
    const missing = [];
    for (const entry of entries) {
      if (!entry.url) continue;
      const origin = new URL(entry.url).origin;
      if (seen.has(origin)) continue;
      seen.add(origin);
      if (!await assetStore('readonly', store => store.get(origin)).catch(() => null)) missing.push(entry);
    }
    if (!missing.length) return;
    // 缺图标时随机等 1–360 秒再取，避开打开标签页时的网络高峰；导入后立即取
    if (!iconsRefresh) {
      const gap = autoIconsEvery === 'hour' ? 3600000 : autoIconsEvery === 'day' ? 86400000 : 0;
      if (gap && Date.now() - (iconAutoFetchAt ?? 0) < gap) return;
      await chrome.storage.local.set({ iconAutoFetchAt: Date.now() });
      await new Promise(resolve => setTimeout(resolve, 1000 + Math.random() * 359000));
    }
    const queue = [...missing];
    const worker = async () => {
      while (queue.length) {
        const entry = queue.shift();
        try {
          await fetchIcon(entry, { access: Promise.resolve(true), reuseCached: true, onStatus() {}, onSaved() {} });
        } catch {
          continue;
        }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    resetIconURLs();
    renderGrid();
  } catch {
    // 自动补图失败时保留名称首字，手动点「获取图标」仍可重试。
  } finally {
    autoFetching = false;
  }
}

function settleTile(id, point) {
  if (!point || document.documentElement.classList.contains('calm-motion')
    || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const tile = grid.querySelector(`[data-tile="${CSS.escape(id)}"]`);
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
  locked: () => prefs.lockLayout,
  folderOf: id => entries.find(entry => entry.id === id)?.folderId ?? null,
  settle: settleTile,
  canGroup(sourceId, targetId) {
    const source = entries.find(entry => entry.id === sourceId);
    const target = entries.find(entry => entry.id === targetId);
    return !folderId && source?.url && (target?.url || target?.folder);
  },
  move,
  group: (source, target) => changeEntries(list => groupIcons(list, source, target)),
  folderExit: byId('folder-backdrop'),
  refresh: renderGrid,
  isInFolder: () => Boolean(folderId),
  shouldExitFolder(x, y) {
    if (!folderId) return false;
    const pad = 14;
    const inside = rect => x >= rect.left - pad && x <= rect.right + pad && y >= rect.top - pad && y <= rect.bottom + pad;
    return !inside(byId('folder-shell').getBoundingClientRect()) && !inside(byId('folder-bar').getBoundingClientRect());
  },
  exitFolder() {
    if (!folderId) return false;
    const finish = () => {
      folderId = undefined;
      currentPage = rootPage;
      renderGrid();
      return true;
    };
    if (document.documentElement.classList.contains('calm-motion')
      || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      return Promise.resolve(finish());
    }
    launch.classList.add('folder-closing');
    byId('folder-backdrop').classList.add('backdrop-leaving');
    return new Promise(resolve => {
      setTimeout(() => {
        launch.classList.remove('folder-closing');
        byId('folder-backdrop').classList.remove('backdrop-leaving');
        resolve(finish());
      }, 260);
    });
  },
  isFolder: id => entries.some(entry => entry.id === id && entry.folder),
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
    const entry = entries.find(item => item.id === id);
    if (entry?.url) await cacheIcons([entry]);
    await changeEntries(list => moveOutOfFolder(list, id, parent));
    const index = entries.filter(item => !item.folderId).findIndex(item => item.id === id);
    if (index >= 0) rootPage = Math.floor(index / pageSize);
    openFolder();
    grid.querySelector(`[data-tile="${CSS.escape(id)}"]`)?.focus();
    settleTile(id, point);
  },
  onError: () => { launchStatus.textContent = '图标位置未保存，请重试。'; }
});
iconChanges.onmessage = () => {
  resetIconURLs();
  renderGrid();
};
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.entries) showEntries(changes.entries.newValue ?? [gear]);
  if (changes.showNames) applyNames(changes.showNames.newValue);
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
  if (changes.iconsResetAt) {
    resetIconURLs();
    renderGrid();
  }
  const prefKeys = Object.keys(DEFAULT_PREFS);
  if (prefKeys.some(key => changes[key])) {
    chrome.storage.local.get(prefKeys).then(values => {
      prefs = readPrefs(values);
      applyPrefs(prefs);
      if (changes.showDots || changes.iconTarget) renderGrid();
      const nextSize = pageSizeFor(prefs);
      if (nextSize !== pageSize) {
        pageSize = nextSize;
        currentPage = 0;
        renderGrid();
      }
    });
  }
});
Promise.all([readEntries(), chrome.storage.local.get(['showNames', 'searchEngine', 'customEngines', ...Object.keys(DEFAULT_PREFS)])]).then(([stored, saved]) => {
  prefs = readPrefs(saved);
  applyPrefs(prefs);
  pageSize = pageSizeFor(prefs);
  applyNames(saved.showNames);
  customEngines = Array.isArray(saved.customEngines) ? saved.customEngines : [];
  rebuildEngines();
  if (searchEngines[saved.searchEngine]) searchEngine = saved.searchEngine;
  renderSearchEngine();
  const cleaned = collapseSmallFolders(stored);
  showEntries(cleaned);
  if (prefs.focusSearch && !prefs.hideSearch) searchInput.focus();
  if (cleaned !== stored) changeEntries(list => list).catch(() => {
    launchStatus.textContent = '文件夹整理未保存，请重新打开新标签页。';
  });
  setTimeout(ensureIcons, 1200);
}).catch(() => {
  byId('load-error').textContent = '未能读取入口，请重新打开新标签页。';
});
