import { askAction } from '../dialog.js';
import { assetStore, gear } from '../storage.js';

const maxFileSize = 40 * 1024 * 1024;

function toDataURL(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function readAssets() {
  return assetStore('readonly', store => new Promise((resolve, reject) => {
    const assets = {};
    const request = store.openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) {
        resolve(assets);
        return;
      }
      assets[cursor.key] = cursor.value;
      cursor.continue();
    };
    request.onerror = () => reject(request.error);
  }));
}

async function exportBackup() {
  const { entries, showNames } = await chrome.storage.local.get(['entries', 'showNames']);
  const assets = await readAssets();
  const encoded = {};
  for (const [key, blob] of Object.entries(assets)) {
    if (blob instanceof Blob) encoded[key] = await toDataURL(blob);
  }
  const backup = {
    app: 'launch-tab',
    version: 1,
    exportedAt: new Date().toISOString(),
    entries: entries ?? [gear],
    showNames: showNames === true,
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
  const decoded = [];
  let total = 0;
  for (const [key, value] of Object.entries(assets)) {
    if (typeof value !== 'string' || !value.startsWith('data:image/')) continue;
    total += value.length;
    if (total > maxFileSize) throw new Error('备份中的图片总大小超过 40 MB。');
    decoded.push([key, await (await fetch(value)).blob()]);
  }
  const confirmed = await askAction({
    title: '导入备份？',
    message: `将用 ${entries.length - 1} 个入口和 ${decoded.length} 个图片覆盖当前启动台，现有数据会被替换。`,
    accept: '导入并覆盖',
    destructive: true
  });
  if (!confirmed) return;
  await chrome.storage.local.set({ entries, showNames: payload.showNames === true });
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
    } catch {
      status.textContent = '导出失败，请重试。';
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
