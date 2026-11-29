import { askAction } from '../dialog.js';
import { iconChanges } from '../icons.js';
import { assetStore, gear, getAllBlobAssets, migrateDockData, sanitizeDockIds, sanitizeEntries, seedEntries } from '../storage.js';

const maxFileSize = 40 * 1024 * 1024;

function toDataURL(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function mapBatched(items, batchSize, fn) {
  const results = [];
  for (let i = 0; i < items.length; i += batchSize) {
    results.push(...await Promise.all(items.slice(i, i + batchSize).map(fn)));
  }
  return results;
}

async function exportBackup() {
  const { entries, dockIds, showNames, nameHover, showDock } = await chrome.storage.local.get(['entries', 'dockIds', 'showNames', 'nameHover', 'showDock']);
  const { entries: cleanEntriesList, dockIds: cleanDockIds } = migrateDockData(entries ?? [gear], dockIds);
  const assets = await getAllBlobAssets();
  const encoded = Object.fromEntries(await mapBatched(
    Object.entries(assets),
    8,
    async ([key, blob]) => [key, await toDataURL(blob)]
  ));
  const backup = {
    app: 'launch-tab',
    version: 2,
    exportedAt: new Date().toISOString(),
    entries: cleanEntriesList,
    dockIds: cleanDockIds,
    showNames: showNames === true,
    nameHover: nameHover === true,
    showDock: showDock !== false,
    assets: encoded
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(backup)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `launch-tab-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return Object.keys(encoded).length;
}

function cleanEntries(value) {
  if (!Array.isArray(value)) throw new Error('备份文件缺少启动台数据。');
  return [...sanitizeEntries(value, { keepFolderIds: true }), { ...gear }];
}

async function importBackup(text) {
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error('这不是有效的 JSON 备份文件。');
  }
  if (payload?.app !== 'launch-tab' || ![1, 2].includes(payload.version)) {
    throw new Error('这个文件不是 Launch Tab 的备份，或版本不受支持。');
  }
  const entries = cleanEntries(payload.entries);
  const assets = payload.assets && typeof payload.assets === 'object' ? payload.assets : {};
  const items = [];
  let total = 0;
  for (const [key, value] of Object.entries(assets)) {
    if (typeof value !== 'string' || !value.startsWith('data:image/')) continue;
    total += value.length;
    if (total > maxFileSize) throw new Error('备份中的图片总大小超过 40 MB。');
    items.push([key, value]);
  }
  const confirmed = await askAction({
    title: '导入备份？',
    message: `将用 ${entries.length - 1} 个入口和 ${items.length} 个图片覆盖当前启动台，现有数据会被替换。`,
    accept: '导入并覆盖',
    destructive: true
  });
  if (!confirmed) return;
  const decoded = await mapBatched(items, 8, async ([key, value]) => [key, await (await fetch(value)).blob()]);
  const restored = {
    entries,
    dockIds: [],
    showNames: payload.showNames === true,
    nameHover: payload.nameHover === true,
    iconsRefresh: true
  };
  if (payload.version >= 2) {
    const legacyDockIds = payload.entries
      .filter(item => item?.dock === true && typeof item.id === 'string' && item.id !== gear.id)
      .map(item => item.id);
    const rawDockIds = [
      ...(Array.isArray(payload.dockIds) ? payload.dockIds : []),
      ...legacyDockIds
    ];
    restored.dockIds = sanitizeDockIds(rawDockIds, entries);
    restored.showDock = payload.showDock !== false;
  }
  await chrome.storage.local.set(restored);
  await assetStore('readwrite', store => {
    store.clear();
    for (const [key, blob] of decoded) store.put(blob, key);
  });
  location.reload();
}

export function bindBackupControls() {
  const byId = id => document.getElementById(id);
  const input = byId('import-backup');
  const status = byId('backup-status');
  byId('export-backup').onclick = async () => {
    status.textContent = '正在生成备份…';
    try {
      const count = await exportBackup();
      status.textContent = `备份已导出，包含 ${count} 个本地图片。`;
    } catch (error) {
      status.textContent = `导出失败：${error?.message || error}`;
    }
  };
  const dataStatus = byId('data-status');
  byId('clear-dock').onclick = async () => {
    if (!await askAction({ title: '清空 Dock？', message: '只移除 Dock 里的快捷方式，主页的网站和文件夹不会被删除。', accept: '清空 Dock', destructive: true })) return;
    try {
      await chrome.storage.local.set({ dockIds: [] });
      dataStatus.textContent = 'Dock 已清空。';
    } catch {
      dataStatus.textContent = '清空失败，请重试。';
    }
  };
  byId('clear-icons').onclick = async () => {
    if (!await askAction({ title: '清空图标缓存？', message: '网址会保留，图标下次按需重新获取。', accept: '清空缓存', destructive: true })) return;
    try {
      await assetStore('readwrite', store => store.clear());
      iconChanges.postMessage('reset');
      await chrome.storage.local.set({ iconsResetAt: Date.now() });
      dataStatus.textContent = '图标缓存已清空。';
    } catch {
      dataStatus.textContent = '清空失败，请重试。';
    }
  };
  byId('reset-sites').onclick = async () => {
    if (!await askAction({ title: '恢复默认网站？', message: '当前入口和文件夹会被内置网站替换。', accept: '恢复默认', destructive: true })) return;
    try {
      const seeded = await seedEntries();
      await chrome.storage.local.set({ entries: seeded.length ? [...seeded, gear] : [gear], dockIds: [], iconsRefresh: true });
      dataStatus.textContent = '已恢复默认网站。';
    } catch {
      dataStatus.textContent = '恢复失败，请重试。';
    }
  };
  input.onchange = async () => {
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    status.textContent = '';
    if (file.size > maxFileSize) {
      status.textContent = '备份文件超过 40 MB。';
      return;
    }
    try {
      await importBackup(await file.text());
    } catch (error) {
      status.textContent = error.message || '导入失败，请重试。';
    }
  };
}
