import { assetStore } from '../storage.js';

const byId = id => document.getElementById(id);
const wallpaperChanges = new BroadcastChannel('launch-tab-wallpaper');
const wallpaperImage = byId('wallpaper-image');
const wallpaperKey = 'wallpaper';
let wallpaperURL;
let savedWallpaper = {};

let syncControls = () => {};

function applyWallpaper(value = {}) {
  savedWallpaper = value;
  const { color, blur = 0, image, fit = 'cover' } = value;
  syncControls(value);
  if (color) document.body.style.setProperty('--wallpaper-color', color);
  else document.body.style.removeProperty('--wallpaper-color');
  document.body.style.setProperty('--wallpaper-blur', `${blur}px`);
  wallpaperImage.style.objectFit = fit === 'contain' ? 'contain' : 'cover';
  const oldURL = wallpaperURL;
  wallpaperURL = image ? URL.createObjectURL(image) : undefined;
  if (wallpaperURL) wallpaperImage.src = wallpaperURL;
  else wallpaperImage.removeAttribute('src');
  byId('wallpaper').hidden = !wallpaperURL;
  const thumb = byId('wallpaper-thumb');
  if (thumb) {
    thumb.hidden = !wallpaperURL;
    if (wallpaperURL) thumb.src = wallpaperURL;
    else thumb.removeAttribute('src');
  }
  if (oldURL) URL.revokeObjectURL(oldURL);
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
    await navigator.locks.request('launch-tab-wallpaper', async () => {
      const current = await assetStore('readonly', store => store.get(wallpaperKey));
      const next = { ...current, ...patch };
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
    await navigator.locks.request('launch-tab-wallpaper', async () => {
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
    backgroundColor.value = color ?? '#0e0818';
    backgroundBlur.value = blur;
    byId('blur-value').value = blur;
    backgroundBlur.disabled = !image;
    backgroundFit.value = fit === 'contain' ? 'contain' : 'cover';
    backgroundFit.disabled = !image;
    removeBackground.hidden = !image;
  };
  syncControls(savedWallpaper);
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
loadWallpaper();
