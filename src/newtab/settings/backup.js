import { askAction } from '../dialog.js';
import { iconChanges } from '../icons.js';
import { assetStore, gear, seedEntries } from '../storage.js';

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

async function readAssets() {
  const assets = {};
  await assetStore('readonly', store => new Promise((resolve, reject) => {
    const request = store.openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) {
        resolve();
        return;
      }
      if (cursor.value instanceof Blob) assets[cursor.key] = cursor.value;
      cursor.continue();
    };
    request.onerror = () => reject(request.error);
  }));
  return assets;
}

async function exportBackup() {
  const { entries, showNames, nameHover } = await chrome.storage.local.get(['entries', 'showNames', 'nameHover']);
  const assets = await readAssets();
  const encoded = Object.fromEntries(await mapBatched(
    Object.entries(assets),
    8,
    async ([key, blob]) => [key, await toDataURL(blob)]
  ));
  const backup = {
    app: 'launch-tab',
    version: 1,
    exportedAt: new Date().toISOString(),
    entries: entries ?? [gear],
    showNames: showNames === true,
    nameHover: nameHover === true,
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
  const entries = [];
  const folders = new Set();
  for (const item of value) {
    if (!item || typeof item.id !== 'string' || !item.id || item.id === gear.id) continue;
    if (item.folder === true) {
      folders.add(item.id);
      entries.push({ id: item.id, name: String(item.name || '文件夹').slice(0, 120), folder: true });
      continue;
    }
    let url;
    try {
      url = new URL(item.url);
    } catch {
      continue;
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) continue;
    entries.push({
      id: item.id,
      name: String(item.name || url.hostname).slice(0, 120),
      url: url.href,
      ...(typeof item.folderId === 'string' ? { folderId: item.folderId } : {})
    });
  }
  for (const entry of entries) {
    if (entry.folderId && !folders.has(entry.folderId)) delete entry.folderId;
  }
  entries.push({ ...gear });
  return entries;
}

async function importBackup(text) {
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error('这不是有效的 JSON 备份文件。');
  }
  if (payload?.app !== 'launch-tab' || payload.version !== 1) {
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
  const decoded = await mapBatched(items, 8, async ([key, value]) => [key, await (await fetch(value)).blob()]);
  const confirmed = await askAction({
    title: '导入备份？',
    message: `将用 ${entries.length - 1} 个入口和 ${decoded.length} 个图片覆盖当前启动台，现有数据会被替换。`,
    accept: '导入并覆盖',
    destructive: true
  });
  if (!confirmed) return;
  await chrome.storage.local.set({ entries, showNames: payload.showNames === true, nameHover: payload.nameHover === true, iconsRefresh: true });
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
      await chrome.storage.local.set({ entries: seeded.length ? [...seeded, gear] : [gear], iconsRefresh: true });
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
