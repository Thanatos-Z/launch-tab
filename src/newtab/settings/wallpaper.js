import { assetStore } from '../storage.js';

const byId = id => document.getElementById(id);
const wallpaperChanges = new BroadcastChannel('launch-tab-wallpaper');
const wallpaperImage = byId('wallpaper-image');
const wallpaperKey = 'wallpaper';
const wallpaperBox = byId('wallpaper');
let wallpaperURL;
let currentImageId;
let currentImageBlob;
let savedWallpaper = {};

if (wallpaperImage) wallpaperImage.decoding = 'async';

let syncControls = () => {};

function syncThumb() {
  const thumb = byId('wallpaper-thumb');
  if (!thumb) return;
  thumb.hidden = !wallpaperURL;
  if (wallpaperURL && thumb.src !== wallpaperURL) thumb.src = wallpaperURL;
  else if (!wallpaperURL) thumb.removeAttribute('src');
}

function applyWallpaper(value = {}) {
  savedWallpaper = value;
  const { color, blur = 0, image, imageId, fit = 'cover' } = value;
  syncControls(value);
  if (color) document.body.style.setProperty('--wallpaper-color', color);
  else document.body.style.removeProperty('--wallpaper-color');
  document.body.style.setProperty('--wallpaper-blur', `${blur}px`);
  if (blur > 0) document.body.style.setProperty('--wallpaper-filter', `blur(${blur}px)`);
  else document.body.style.removeProperty('--wallpaper-filter');
  wallpaperImage.style.objectFit = fit === 'contain' ? 'contain' : 'cover';
  const imageChanged = image
    ? (imageId ? imageId !== currentImageId || !wallpaperURL : image !== currentImageBlob)
    : Boolean(wallpaperURL || currentImageId || currentImageBlob);
  if (imageChanged) {
    currentImageId = image ? imageId : undefined;
    currentImageBlob = image || undefined;
    const oldURL = wallpaperURL;
    wallpaperURL = image ? URL.createObjectURL(image) : undefined;
    if (wallpaperURL) wallpaperImage.src = wallpaperURL;
    else wallpaperImage.removeAttribute('src');
    wallpaperBox.hidden = !wallpaperURL;
    if (oldURL) URL.revokeObjectURL(oldURL);
  }
  syncThumb();
}

async function resizeWallpaper(file) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024) {
    throw new Error('请选择 10 MB 以内的 PNG、JPEG 或 WebP 图片。');
  }
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error('无法读取这张图片。'); });
  const canvas = document.createElement('canvas');
  try {
    const scale = Math.min(1, 2560 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  } finally {
    bitmap.close();
  }
  return new Promise((resolve, reject) => canvas.toBlob(blob => {
    canvas.width = 0;
    canvas.height = 0;
    if (blob) resolve(blob);
    else reject(new Error('无法保存这张图片。'));
  }, 'image/webp', .88));
}

async function updateWallpaper(makePatch) {
  const fieldset = byId('background-settings');
  const feedback = byId('settings-status');
  fieldset.disabled = true;
  feedback.textContent = '';
  try {
    const patch = await makePatch();
    const nextPatch = 'image' in patch
      ? { ...patch, imageId: patch.image ? crypto.randomUUID() : null }
      : patch;
    await navigator.locks.request('launch-tab-wallpaper', async () => {
      const current = await assetStore('readonly', store => store.get(wallpaperKey));
      const next = { ...current, ...nextPatch };
      await assetStore('readwrite', store => store.put(next, wallpaperKey));
      applyWallpaper(next);
    });
    wallpaperChanges.postMessage(wallpaperKey);
  } catch (error) {
    applyWallpaper(savedWallpaper);
    feedback.textContent = error.message || '背景未保存，请重试。';
  } finally {
    fieldset.disabled = false;
  }
}

async function loadWallpaper() {
  try {
    await navigator.locks.request('launch-tab-wallpaper', { mode: 'shared' }, async () => {
      applyWallpaper(await assetStore('readonly', store => store.get(wallpaperKey)));
    });
  } catch {
    const feedback = byId('settings-status');
    if (feedback) feedback.textContent = '未能读取已保存的背景。';
  }
}
export function bindWallpaperControls() {
  const backgroundColor = byId('background-color');
  const backgroundBlur = byId('background-blur');
  const backgroundFile = byId('background-file');
  const removeBackground = byId('remove-background');
  const backgroundFit = byId('wallpaper-fit');
  syncControls = ({ color, blur = 0, image, fit = 'cover' }) => {
    backgroundColor.value = color ?? '#120d0b';
    backgroundBlur.value = blur;
    byId('blur-value').value = blur;
    backgroundBlur.disabled = !image;
    backgroundFit.value = fit === 'contain' ? 'contain' : 'cover';
    backgroundFit.disabled = !image;
    removeBackground.hidden = !image;
  };
  syncControls(savedWallpaper);
  syncThumb();
  backgroundColor.onchange = () => updateWallpaper(() => ({ color: backgroundColor.value }));
  backgroundBlur.oninput = () => { byId('blur-value').value = backgroundBlur.value; };
  backgroundBlur.onchange = () => updateWallpaper(() => ({ blur: backgroundBlur.valueAsNumber }));
  backgroundFit.onchange = () => updateWallpaper(() => ({ fit: backgroundFit.value }));
  backgroundFile.onchange = () => {
    const file = backgroundFile.files[0];
    backgroundFile.value = '';
    if (file) updateWallpaper(async () => ({ image: await resizeWallpaper(file) }));
  };
  removeBackground.onclick = () => updateWallpaper(() => ({ image: null }));
}

wallpaperChanges.onmessage = loadWallpaper;
window.addEventListener('pagehide', event => {
  if (event.persisted) return;
  if (wallpaperURL) {
    URL.revokeObjectURL(wallpaperURL);
    wallpaperURL = undefined;
    currentImageId = undefined;
    currentImageBlob = undefined;
  }
});
loadWallpaper();
