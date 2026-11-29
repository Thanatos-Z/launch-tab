const gear = { id: 'settings', name: '设置' };
const originCache = new Map();
let database;

function originOf(url) {
  let origin = originCache.get(url);
  if (!origin) {
    origin = new URL(url).origin;
    if (originCache.size >= 1000) originCache.clear();
    originCache.set(url, origin);
  }
  return origin;
}

function openDB() {
  if (!database) {
    const pending = new Promise((resolve, reject) => {
      const request = indexedDB.open('launch-tab', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('icons');
      request.onsuccess = () => {
        const db = request.result;
        db.onclose = () => { if (database === pending) database = undefined; };
        db.onversionchange = () => {
          db.close();
          if (database === pending) database = undefined;
        };
        resolve(db);
      };
      request.onerror = () => reject(request.error);
    }).catch(error => {
      if (database === pending) database = undefined;
      throw error;
    });
    database = pending;
  }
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

async function hasAsset(key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('icons', 'readonly');
    const request = transaction.objectStore('icons').getKey(key);
    transaction.oncomplete = () => resolve(request.result !== undefined);
    transaction.onabort = () => reject(transaction.error);
    transaction.onerror = () => reject(transaction.error);
  });
}

async function getAllBlobAssets() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('icons', 'readonly');
    const store = transaction.objectStore('icons');
    const keysReq = store.getAllKeys();
    const valuesReq = store.getAll();
    transaction.oncomplete = () => {
      const assets = {};
      const keys = keysReq.result;
      const values = valuesReq.result;
      for (let i = 0; i < keys.length; i++) {
        if (values[i] instanceof Blob) assets[keys[i]] = values[i];
      }
      resolve(assets);
    };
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
    const folderId = keepFolderIds && typeof item.folderId === 'string' ? item.folderId : undefined;
    entries.push({
      id: item.id,
      name: String(item.name || url.hostname).slice(0, 120),
      url: url.href,
      ...(folderId ? { folderId } : {})
    });
  }
  if (keepFolderIds) {
    for (const entry of entries) {
      if (entry.folderId && !folders.has(entry.folderId)) delete entry.folderId;
    }
  }
  return entries;
}

function sanitizeDockIds(value, entries) {
  if (!Array.isArray(value) || !value.length) return [];
  let validIds;
  if (entries instanceof Map || entries instanceof Set) {
    validIds = entries;
  } else {
    validIds = new Set();
    for (const entry of entries) {
      if (entry && typeof entry.id === 'string' && entry.id && entry.id !== gear.id) {
        validIds.add(entry.id);
      }
    }
  }
  const seen = new Set();
  const result = [];
  for (const id of value) {
    if (typeof id !== 'string' || id === gear.id || !validIds.has(id) || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

function migrateDockData(entries, storedDockIds) {
  let entriesChanged = false;
  const legacyIds = [];
  const nextEntries = entries.map(entry => {
    if (!entry || !('dock' in entry)) return entry;
    entriesChanged = true;
    if (entry.dock === true && entry.id !== gear.id) legacyIds.push(entry.id);
    const { dock, ...rest } = entry;
    return rest;
  });
  const cleanedEntries = entriesChanged ? nextEntries : entries;
  const combined = Array.isArray(storedDockIds) ? [...storedDockIds, ...legacyIds] : legacyIds;
  const dockIds = sanitizeDockIds(combined, cleanedEntries);
  const dockChanged = Array.isArray(storedDockIds)
    ? dockIds.length !== storedDockIds.length || dockIds.some((id, i) => id !== storedDockIds[i])
    : dockIds.length > 0;
  return { entries: cleanedEntries, dockIds, migrated: entriesChanged || dockChanged };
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

async function ensureEntries(stored) {
  if (Array.isArray(stored)) return stored;
  const seeded = await seedEntries();
  const entries = seeded.length ? [...seeded, gear] : [gear];
  await chrome.storage.local.set({ entries });
  return entries;
}

async function readEntries() {
  return ensureEntries((await chrome.storage.local.get('entries')).entries);
}

function includesOrigin(list, origin) {
  return list.some(entry => entry.url && originOf(entry.url) === origin);
}

export { assetStore, ensureEntries, gear, getAllBlobAssets, getAssetKeys, getAssets, hasAsset, includesOrigin, migrateDockData, originOf, readEntries, sanitizeDockIds, sanitizeEntries, seedEntries };
