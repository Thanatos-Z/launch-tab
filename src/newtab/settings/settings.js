import { loadDialog } from '../dialog.js';
import { bindBackupControls } from './backup.js';
import { bindWallpaperControls } from './wallpaper.js';

const byId = id => document.getElementById(id);
let ready;

export function applyNames(value) {
  byId('launch').classList.toggle('show-names', value === true);
}

function bindSelect(id, key, values, { fallback = values[0], cast = value => value } = {}) {
  const control = byId(id);
  let current = fallback;
  const valid = value => values.map(String).includes(String(value)) ? cast(value) : fallback;
  chrome.storage.local.get(key).then(saved => {
    current = valid(saved[key]);
    control.value = String(current);
  }).catch(() => {});
  control.onchange = async () => {
    const previous = current;
    const next = cast(control.value);
    control.disabled = true;
    byId('settings-status').textContent = '';
    try {
      await chrome.storage.local.set({ [key]: next });
      current = next;
    } catch {
      control.value = String(previous);
      byId('settings-status').textContent = '设置未保存，请重试。';
    } finally {
      control.disabled = false;
    }
  };
}

function bindToggle(id, key, apply = () => {}, fallback = false) {
  const control = byId(id);
  let value = false;
  const set = next => {
    value = next === true;
    control.checked = value;
    apply(value);
  };
  chrome.storage.local.get(key).then(saved => set(saved[key] === undefined ? fallback : saved[key])).catch(() => {});
  control.onchange = async () => {
    const next = control.checked;
    control.disabled = true;
    byId('settings-status').textContent = '';
    try {
      await chrome.storage.local.set({ [key]: next });
      set(next);
    } catch {
      set(value);
      byId('settings-status').textContent = '设置未保存，请重试。';
    } finally {
      control.disabled = false;
    }
  };
}

const nameModes = ['always', 'hover', 'never'];

function bindNameDisplay() {
  const control = byId('name-display');
  const status = byId('settings-status');
  let current = 'never';
  chrome.storage.local.get(['showNames', 'nameHover']).then(saved => {
    current = saved.showNames === true ? 'always' : saved.nameHover === true ? 'hover' : 'never';
    control.value = current;
  }).catch(() => {});
  control.onchange = async () => {
    const next = nameModes.includes(control.value) ? control.value : 'never';
    control.disabled = true;
    status.textContent = '';
    try {
      await chrome.storage.local.set({ showNames: next === 'always', nameHover: next === 'hover' });
      current = next;
    } catch {
      control.value = current;
      status.textContent = '设置未保存，请重试。';
    } finally {
      control.disabled = false;
    }
  };
}

const defaultEngines = [['google', 'Google'], ['bing', 'Bing'], ['duckduckgo', 'DuckDuckGo'], ['baidu', '百度']];let customEngines = [];
let selectedEngine = 'google';

function usableTemplate(template) {
  if (typeof template !== 'string' || !template.includes('{q}')) return false;
  try {
    const url = new URL(template.replaceAll('{q}', 'test'));
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

function renderEngineSettings() {
  const select = byId('search-engine');
  const known = [...defaultEngines.map(([value]) => value), ...customEngines.map(engine => engine.id)];
  if (!known.includes(selectedEngine)) selectedEngine = 'google';
  select.replaceChildren(
    ...defaultEngines.map(([value, label]) => new Option(label, value)),
    ...customEngines.map(engine => new Option(engine.name, engine.id))
  );
  select.value = selectedEngine;
  const list = byId('custom-engine-list');
  list.hidden = customEngines.length === 0;
  list.replaceChildren(...customEngines.map(engine => {
    const row = document.createElement('div');
    row.className = 'list-row';
    const copy = document.createElement('div');
    copy.className = 'row-copy';
    const name = document.createElement('strong');
    name.textContent = engine.name;
    const url = document.createElement('small');
    url.textContent = engine.template;
    copy.append(name, url);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'link-button';
    remove.textContent = '删除';
    remove.onclick = () => removeCustomEngine(engine.id);
    row.append(copy, remove);
    return row;
  }));
}

async function removeCustomEngine(id) {
  const previous = { customEngines, selectedEngine };
  customEngines = customEngines.filter(engine => engine.id !== id);
  if (selectedEngine === id) selectedEngine = 'google';
  try {
    await chrome.storage.local.set({ customEngines, searchEngine: selectedEngine });
    renderEngineSettings();
  } catch {
    ({ customEngines, selectedEngine } = previous);
    renderEngineSettings();
    byId('settings-status').textContent = '设置未保存，请重试。';
  }
}

function bindSearchEngine() {
  const select = byId('search-engine');
  const form = byId('custom-engine-form');
  const nameInput = byId('engine-name');
  const urlInput = byId('engine-url');
  const status = byId('settings-status');
  chrome.storage.local.get(['searchEngine', 'customEngines']).then(saved => {
    customEngines = (Array.isArray(saved.customEngines) ? saved.customEngines : [])
      .filter(engine => engine && typeof engine.id === 'string' && typeof engine.name === 'string' && usableTemplate(engine.template));
    selectedEngine = typeof saved.searchEngine === 'string' ? saved.searchEngine : 'google';
    renderEngineSettings();
  }).catch(() => {});
  select.onchange = async () => {
    const previous = selectedEngine;
    selectedEngine = select.value;
    try {
      await chrome.storage.local.set({ searchEngine: selectedEngine });
    } catch {
      selectedEngine = previous;
      renderEngineSettings();
      status.textContent = '设置未保存，请重试。';
    }
  };
  form.onsubmit = async event => {
    event.preventDefault();
    const name = nameInput.value.trim().slice(0, 40);
    const template = urlInput.value.trim();
    if (!name) {
      status.textContent = '请输入引擎名称。';
      nameInput.focus();
      return;
    }
    if (!usableTemplate(template)) {
      status.textContent = '搜索地址必须是 HTTP(S) 网址，并用 {q} 表示搜索词。';
      urlInput.focus();
      return;
    }
    const previous = { customEngines, selectedEngine };
    const engine = { id: `custom-${crypto.randomUUID()}`, name, template };
    customEngines = [...customEngines, engine];
    selectedEngine = engine.id;
    try {
      await chrome.storage.local.set({ customEngines, searchEngine: selectedEngine });
      form.reset();
      renderEngineSettings();
      status.textContent = `已添加 ${name}。`;
    } catch {
      ({ customEngines, selectedEngine } = previous);
      renderEngineSettings();
      status.textContent = '设置未保存，请重试。';
    }
  };
}

async function mount() {
  const dialog = await loadDialog(import.meta.url, 'settings');
  const categories = [...dialog.querySelectorAll('[data-settings-panel]')];
  for (const category of categories) {
    category.onclick = () => {
      for (const button of categories) {
        const selected = button === category;
        button.setAttribute('aria-pressed', String(selected));
        byId(button.dataset.settingsPanel).hidden = !selected;
      }
    };
  }
  bindNameDisplay();
  bindToggle('auto-icons', 'autoIcons');
  bindToggle('icon-service', 'iconService', () => {}, true);
  bindToggle('hide-search', 'hideSearch');
  bindToggle('calm-motion', 'calmMotion');
  bindToggle('show-dots', 'showDots', () => {}, true);
  bindToggle('lock-layout', 'lockLayout');
  bindToggle('focus-search', 'focusSearch');
  bindSelect('theme-select', 'theme', ['dark', 'light', 'system'], { fallback: 'dark' });
  bindSelect('font-select', 'fontScale', ['small', 'default', 'large'], { fallback: 'default' });
  bindSelect('icon-radius', 'iconRadius', ['square', 'rounded', 'circle'], { fallback: 'rounded' });
  bindSelect('icon-target', 'iconTarget', ['current', 'newtab'], { fallback: 'current' });
  bindSelect('grid-cols', 'gridCols', [5, 6, 7, 8], { fallback: 7, cast: Number });
  bindSelect('grid-rows', 'gridRows', [3, 4, 5], { fallback: 4, cast: Number });
  bindSelect('icon-size', 'iconSize', ['compact', 'standard', 'large'], { fallback: 'standard' });
  bindSelect('grid-gap', 'gridGap', ['tight', 'normal', 'roomy'], { fallback: 'tight' });
  bindSelect('search-width', 'searchWidth', ['narrow', 'standard', 'wide'], { fallback: 'standard' });
  bindSelect('search-target', 'searchTarget', ['current', 'newtab'], { fallback: 'current' });
  bindSelect('auto-icons-every', 'autoIconsEvery', ['tab', 'hour', 'day'], { fallback: 'tab' });
  bindSelect('icon-quality', 'iconQuality', [128, 256, 512], { fallback: 256, cast: Number });
  bindSearchEngine();
  bindWallpaperControls();
  bindBackupControls();
  return dialog;
}

export async function openSettings() {
  ready ??= mount().catch(error => { ready = undefined; throw error; });
  (await ready).showModal();
}
