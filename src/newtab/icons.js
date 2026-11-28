import { assetStore, includesOrigin, readEntries } from './storage.js';

const limit = 256 * 1024;
const iconByteLimit = 1024 * 1024;
const iconChanges = new BroadcastChannel('launch-tab-icons');

// 只对常见后台类子域名回退到主域，避免把 a.b.pages.dev 这类误判成主域
const serviceHosts = new Set(['www', 'admin', 'store', 'console', 'my', 'app', 'account', 'accounts', 'mail', 'web', 'seller', 'platform', 'cloud', 'dash', 'player', 'shop', 'login']);

function rootDomain(hostname) {
  const parts = hostname.toLowerCase().split('.');
  if (parts.length < 3 || !serviceHosts.has(parts[0])) return;
  const rest = parts.slice(1);
  const lastTwo = rest.slice(-2).join('.');
  const root = /^(?:com|net|org|gov|edu|co)\.[a-z]{2}$/.test(lastTwo) ? rest.slice(-3).join('.') : lastTwo;
  return root === hostname ? undefined : root;
}

function resource(url, deadline) {
  return fetch(url, {
    credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'follow',
    cache: 'no-cache', signal: AbortSignal.any([deadline, AbortSignal.timeout(3500)])
  });
}

async function readPrefix(response, maximum, stop = () => false) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  try {
    while (bytes < maximum && !stop(text)) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value.subarray(0, maximum - bytes), { stream: true });
      bytes += value.byteLength;
    }
    return text + decoder.decode();
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function assetURL(value, page, allowInline = false) {
  const href = value?.trim();
  if (!href) return;
  try {
    const url = new URL(href, page);
    if (url.protocol === 'data:') {
      if (!allowInline || href.length > limit || !/^data:image\/(?:svg\+xml|png|apng|jpeg|gif|webp|avif|bmp|x-icon|ico|vnd\.microsoft\.icon)[;,]/i.test(href)) return;
    } else {
      if (url.username || url.password || !['http:', 'https:'].includes(url.protocol)) return;
      if (url.origin !== page.origin && (url.protocol !== 'https:' || !/\.[a-z][a-z\d-]*$/i.test(url.hostname) || /\.(localhost|local|internal|test)$/i.test(url.hostname))) return;
    }
    url.hash = '';
    return url.href;
  } catch {
    return;
  }
}

function iconHint(url, type, sizes, targetSize = 256) {
  sizes = typeof sizes === 'string' ? sizes : '';
  if (type === 'image/svg+xml' || /\.svg(?:[?#]|$)|^data:image\/svg\+xml[;,]/i.test(url) || /\bany\b/i.test(sizes)) {
    return targetSize + 1;
  }
  return Math.max(0, ...[...(sizes ?? '').matchAll(/(\d+)x(\d+)/gi)]
    .map(([, width, height]) => Math.min(Number(width), Number(height), targetSize)));
}

function rankedIcons(candidates, targetSize = 256) {
  const unique = new Map();
  for (const { url, type, sizes } of candidates) {
    if (!url) continue;
    const hint = iconHint(url, type, sizes, targetSize);
    if (hint > (unique.get(url) ?? -1)) unique.set(url, hint);
  }
  return [...unique].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([url]) => url);
}

async function declaredIcons(homepage, deadline, targetSize = 256) {
  const response = await resource(homepage, deadline);
  if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/html')) {
    await response.body?.cancel().catch(() => {});
    return {};
  }
  const html = await readPrefix(response, limit, text => /<\/head\s*>/i.test(text));
  const template = document.createElement('template');
  template.innerHTML = html.split(/<\/head\s*>/i, 1)[0];
  const page = new URL(response.url);
  const selectors = [
    'link[rel~="icon" i][href]',
    'link[rel~="apple-touch-icon" i][href], link[rel~="apple-touch-icon-precomposed" i][href]',
    'link[rel~="mask-icon" i][href]',
    'meta[name="msapplication-TileImage" i][content]'
  ];
  const candidates = [];
  for (const selector of selectors) {
    for (const node of template.content.querySelectorAll(selector)) {
      candidates.push({
        url: assetURL(node.getAttribute('href') ?? node.getAttribute('content'), page, true),
        type: node.getAttribute('type'),
        sizes: node.getAttribute('sizes')
      });
    }
  }
  const manifest = assetURL(template.content.querySelector('link[rel~="manifest" i][href]')?.getAttribute('href'), page);
  return { icons: rankedIcons(candidates, targetSize), manifest, origin: page.origin };
}

async function manifestIcons(address, deadline, targetSize = 256) {
  const response = await resource(address, deadline);
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {});
    return [];
  }
  const manifest = JSON.parse(await readPrefix(response, 64 * 1024));
  if (!Array.isArray(manifest?.icons)) return [];
  const page = new URL(response.url);
  return rankedIcons(manifest.icons.filter(icon => typeof icon?.src === 'string')
    .map(icon => ({ url: assetURL(icon.src, page, true), sizes: icon.sizes, type: icon.type })), targetSize);
}

async function downloadIcon(entryURL, allowService = true, targetSize = 256) {
  const page = new URL(entryURL);
  page.search = '';
  page.hash = '';
  const homepage = `${page.origin}/`;
  const deadline = AbortSignal.timeout(10000);
  const enoughSize = Math.min(targetSize, 128);
  const attempted = new Set();
  let best;
  const wanted = () => (best?.quality ?? 0) >= enoughSize;
  async function tryIcons(urls) {
    const pending = [];
    for (const url of urls) {
      if (deadline.aborted || wanted() || attempted.size >= 12) break;
      if (attempted.has(url)) continue;
      attempted.add(url);
      pending.push(url);
    }
    let index = 0;
    const worker = async () => {
      while (index < pending.length && !deadline.aborted && !wanted()) {
        const url = pending[index++];
        try {
          const candidate = await downloadIconAt(url, deadline, best?.quality ?? 0, targetSize);
          if (candidate && (!best || candidate.quality >= best.quality)) best = candidate;
        } catch {
          continue;
        }
      }
    };
    const concurrency = Math.min(2, pending.length);
    if (concurrency) await Promise.all(Array.from({ length: concurrency }, worker));
  }
  await tryIcons([`${page.origin}/favicon.ico`]);
  const manifests = new Set();
  const origins = new Set([page.origin]);
  for (const address of new Set([homepage, page.href])) {
    if (deadline.aborted || wanted()) break;
    const { icons = [], manifest, origin } = await declaredIcons(address, deadline, targetSize).catch(() => ({}));
    if (origin) origins.add(origin);
    await tryIcons(icons);
    if (manifest && !manifests.has(manifest) && !deadline.aborted && !wanted()) {
      manifests.add(manifest);
      await tryIcons(await manifestIcons(manifest, deadline, targetSize).catch(() => []));
    }
  }
  if (!wanted()) {
    await tryIcons([...origins].flatMap(origin => [
      `${origin}/favicon.png`, `${origin}/apple-touch-icon.png`, `${origin}/apple-touch-icon-precomposed.png`
    ]));
  }
  // 站点自己拿不到时（如 AWS WAF 拦截、要求登录）用图标服务兜底，只发送域名
  if (allowService && !deadline.aborted && (!best?.quality || best.quality < enoughSize)) {
    const service = `https://www.google.com/s2/favicons?domain=${encodeURIComponent(page.hostname)}&sz=${targetSize}`;
    try {
      const candidate = await downloadIconAt(service, AbortSignal.any([deadline, AbortSignal.timeout(4000)]), best?.quality ?? 0, targetSize);
      if (candidate && (!best || candidate.quality >= best.quality)) best = candidate;
    } catch {
      // 服务也不可用时保留已拿到的图标或首字兜底
    }
  }
  // 管理后台这类子域名往往没有图标，退回主域名再试
  if (!deadline.aborted && (!best?.quality || best.quality < enoughSize)) {
    const root = rootDomain(page.hostname);
    const addresses = root ? [`https://www.${root}/favicon.ico`] : [];
    if (root && allowService) addresses.push(`https://www.google.com/s2/favicons?domain=${encodeURIComponent(root)}&sz=${targetSize}`);
    for (const address of addresses) {
      if (deadline.aborted) break;
      try {
        const candidate = await downloadIconAt(address, AbortSignal.any([deadline, AbortSignal.timeout(4000)]), best?.quality ?? 0, targetSize);
        if (candidate && (!best || candidate.quality >= best.quality)) { best = candidate; break; }
      } catch {
        continue;
      }
    }
  }
  if (best) return best.blob;
  throw new Error('网站没有提供可读取的图标。');
}

async function downloadIconAt(url, deadline, minimumQuality, targetSize = 256) {
  const response = await resource(url, deadline);
  const type = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  if (!response.ok || !response.body || type === 'text/html') {
    await response.body?.cancel().catch(() => {});
    throw new Error('网站没有返回图标。');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > iconByteLimit) {
      await reader.cancel();
      throw new Error('网站图标超过 1 MiB。');
    }
    chunks.push(value);
  }
  const blob = new Blob(chunks, { type });
  let bitmap;
  let objectURL;
  try {
    if (type === 'image/svg+xml' || ['image/x-icon', 'image/vnd.microsoft.icon'].includes(type)) {
      objectURL = URL.createObjectURL(blob);
      bitmap = new Image();
      bitmap.src = objectURL;
      await bitmap.decode();
    } else {
      bitmap = await createImageBitmap(blob);
    }
    const sourceSide = Math.min(bitmap.width, bitmap.height);
    if (!sourceSide) throw new Error('这个图标没有可用的像素尺寸。');
    const quality = Math.min(targetSize, Math.round(sourceSide));
    // 小图不强行放大；只保存不劣于已有候选的版本。
    if (quality < minimumQuality) return null;
    const size = Math.max(16, quality);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const scale = size / Math.max(bitmap.width, bitmap.height);
    const width = bitmap.width * scale;
    const height = bitmap.height * scale;
    canvas.getContext('2d').drawImage(bitmap, (size - width) / 2, (size - height) / 2, width, height);
    const png = await new Promise((resolve, reject) => canvas.toBlob(result => {
      if (result) resolve(result);
      else reject(new Error('不能保存这个图标。'));
    }));
    return { blob: png, quality };
  } finally {
    bitmap?.close?.();
    if (objectURL) URL.revokeObjectURL(objectURL);
  }
}

async function requestIconAccess() {
  return chrome.permissions.request({ origins: ['https://*/*', 'http://*/*'] });
}

async function hasIconAccess() {
  try {
    return await chrome.permissions.contains({ origins: ['https://*/*', 'http://*/*'] });
  } catch {
    return false;
  }
}

async function fetchIcon(entry, { access = requestIconAccess(), reuseCached = false, onStatus, onSaved }) {
  const url = new URL(entry.url);
  const { iconQuality, iconService } = await chrome.storage.local.get(['iconQuality', 'iconService']);
  const quality = Number(iconQuality);
  const targetSize = [128, 256, 512].includes(quality) ? quality : 256;
  if (!await access) throw new Error('未授权图标访问，仍可正常打开网站。');
  if (reuseCached && await assetStore('readonly', store => store.get(url.origin))) return;
  onStatus(`正在获取 ${entry.name} 的图标…`);
  let icon;
  try {
    icon = await downloadIcon(url, iconService !== false, targetSize);
  } catch {
    throw new Error('未能获取图标。启动台会保留旧图标，或显示名称首字。');
  }
  await navigator.locks.request('launch-tab-entries', async () => {
    if (!includesOrigin(await readEntries(), url.origin)) return;
    await assetStore('readwrite', store => store.put(icon, url.origin));
    iconChanges.postMessage(url.origin);
    onSaved(url.origin);
    onStatus(`${entry.name} 的图标已存到本机。`);
  });
}

export { fetchIcon, hasIconAccess, iconChanges, requestIconAccess };
