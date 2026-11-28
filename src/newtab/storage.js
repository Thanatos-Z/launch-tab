const gear = { id: 'settings', name: '设置' };
let database;

function openDB() {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('launch-tab', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('icons');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch(error => {
    database = undefined;
    throw error;
  });
  return database;
}

function assetStore(mode, run) {
  return openDB().then(db => new Promise((resolve, reject) => {
    const transaction = db.transaction('icons', mode);
    const request = run(transaction.objectStore('icons'));
    transaction.oncomplete = () => resolve(request?.result);
    transaction.onabort = () => reject(transaction.error);
    transaction.onerror = () => reject(transaction.error);
  }));
}

async function getAssets(keys) {
  const unique = [...new Set(keys)];
  const result = new Map();
  if (!unique.length) return result;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('icons', 'readonly');
    const store = transaction.objectStore('icons');
    for (const key of unique) {
      const request = store.get(key);
      request.onsuccess = () => {
        if (request.result !== undefined && request.result !== null) {
          result.set(key, request.result);
        }
      };
    }
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = () => reject(transaction.error);
    transaction.onerror = () => reject(transaction.error);
  });
}

async function getAssetKeys() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('icons', 'readonly');
    const request = transaction.objectStore('icons').getAllKeys();
    transaction.oncomplete = () => resolve(new Set(request.result));
    transaction.onabort = () => reject(transaction.error);
    transaction.onerror = () => reject(transaction.error);
  });
}

function sanitizeEntries(value, { keepFolderIds = false } = {}) {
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
      ...(keepFolderIds && typeof item.folderId === 'string' ? { folderId: item.folderId } : {})
    });
  }
  if (keepFolderIds) {
    for (const entry of entries) {
      if (entry.folderId && !folders.has(entry.folderId)) delete entry.folderId;
    }
  }
  return entries;
}

async function seedEntries() {
  try {
    const response = await fetch(new URL('../../data/links.json', import.meta.url));
    if (!response.ok) throw new Error('默认数据不存在。');
    const data = await response.json();
    if (!Array.isArray(data?.entries)) throw new Error('默认数据格式不对。');
    return sanitizeEntries(data.entries);
  } catch {
    return [];
  }
}

async function readEntries() {
  const stored = (await chrome.storage.local.get('entries')).entries;
  if (Array.isArray(stored)) return stored;
  const seeded = await seedEntries();
  const entries = seeded.length ? [...seeded, gear] : [gear];
  await chrome.storage.local.set({ entries });
  return entries;
}

function includesOrigin(list, origin) {
  return list.some(entry => entry.url && new URL(entry.url).origin === origin);
}

export { assetStore, gear, getAssetKeys, getAssets, includesOrigin, readEntries, sanitizeEntries, seedEntries };
