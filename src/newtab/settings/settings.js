import { bindBackdropClose, loadDialog } from '../dialog.js';
import { BUILT_IN_ENGINES, usableTemplate } from '../prefs.js';
import { bindBackupControls } from './backup.js';
import { bindWallpaperControls } from './wallpaper.js';

const byId = id => document.getElementById(id);
let ready;

function bindSelect(id, key, values, saved, { fallback = values[0], cast = value => value } = {}) {
  const control = byId(id);
  const valid = value => values.map(String).includes(String(value)) ? cast(value) : fallback;
  let current = valid(saved[key]);
  control.value = String(current);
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

function bindToggle(id, key, saved, apply = () => {}, fallback = false) {
  const control = byId(id);
  let value = false;
  const set = next => {
    value = next === true;
    control.checked = value;
    apply(value);
  };
  set(saved[key] === undefined ? fallback : saved[key]);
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

function bindNameDisplay(saved) {
  const control = byId('name-display');
  const status = byId('settings-status');
  let current = saved.showNames === true ? 'always' : saved.nameHover === true ? 'hover' : 'never';
  control.value = current;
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

let customEngines = [];
let selectedEngine = 'google';

function renderEngineSettings() {
  const select = byId('search-engine');
  const builtIns = Object.entries(BUILT_IN_ENGINES);
  const known = [...builtIns.map(([value]) => value), ...customEngines.map(engine => engine.id)];
  if (!known.includes(selectedEngine)) selectedEngine = 'google';
  select.replaceChildren(
    ...builtIns.map(([value, { name }]) => new Option(name, value)),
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

function bindSearchEngine(saved) {
  const select = byId('search-engine');
  const form = byId('custom-engine-form');
  const nameInput = byId('engine-name');
  const urlInput = byId('engine-url');
  const status = byId('settings-status');
  customEngines = (Array.isArray(saved.customEngines) ? saved.customEngines : [])
    .filter(engine => engine && typeof engine.id === 'string' && typeof engine.name === 'string' && usableTemplate(engine.template));
  selectedEngine = typeof saved.searchEngine === 'string' ? saved.searchEngine : 'google';
  renderEngineSettings();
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

const settingKeys = [
  'showNames', 'nameHover',
  'autoIcons', 'iconService', 'hideSearch', 'calmMotion', 'hoverScale', 'showDots', 'showDock', 'dockSize', 'dockGap', 'lockLayout', 'focusSearch',
  'theme', 'fontScale', 'iconRadius', 'iconTarget', 'gridCols', 'gridRows',
  'iconSize', 'gridGap', 'searchWidth', 'searchTarget', 'autoIconsEvery', 'iconQuality',
  'searchEngine', 'customEngines'
];

async function mount() {
  const [dialog, saved] = await Promise.all([
    loadDialog(import.meta.url, 'settings'),
    chrome.storage.local.get(settingKeys).catch(() => ({}))
  ]);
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
  bindNameDisplay(saved);
  bindToggle('auto-icons', 'autoIcons', saved);
  bindToggle('icon-service', 'iconService', saved, () => {}, true);
  bindToggle('hide-search', 'hideSearch', saved);
  bindToggle('calm-motion', 'calmMotion', saved);
  bindToggle('hover-scale', 'hoverScale', saved, () => {}, true);
  bindToggle('show-dots', 'showDots', saved, () => {}, true);
  const syncDockControls = enabled => {
    byId('dock-size').disabled = !enabled;
    byId('dock-gap').disabled = !enabled;
  };
  bindToggle('show-dock', 'showDock', saved, syncDockControls, true);
  bindSelect('dock-size', 'dockSize', ['compact', 'standard', 'large'], saved, { fallback: 'standard' });
  bindSelect('dock-gap', 'dockGap', ['tight', 'normal', 'roomy'], saved, { fallback: 'normal' });
  bindToggle('lock-layout', 'lockLayout', saved);
  bindToggle('focus-search', 'focusSearch', saved);
  bindSelect('theme-select', 'theme', ['dark', 'light', 'system'], saved, { fallback: 'dark' });
  bindSelect('font-select', 'fontScale', ['small', 'default', 'large'], saved, { fallback: 'default' });
  bindSelect('icon-radius', 'iconRadius', ['square', 'rounded', 'circle'], saved, { fallback: 'rounded' });
  bindSelect('icon-target', 'iconTarget', ['current', 'newtab'], saved, { fallback: 'current' });
  bindSelect('grid-cols', 'gridCols', [5, 6, 7, 8], saved, { fallback: 7, cast: Number });
  bindSelect('grid-rows', 'gridRows', [3, 4, 5], saved, { fallback: 4, cast: Number });
  bindSelect('icon-size', 'iconSize', ['compact', 'standard', 'large'], saved, { fallback: 'standard' });
  bindSelect('grid-gap', 'gridGap', ['tight', 'normal', 'roomy'], saved, { fallback: 'tight' });
  bindSelect('search-width', 'searchWidth', ['narrow', 'standard', 'wide'], saved, { fallback: 'standard' });
  bindSelect('search-target', 'searchTarget', ['current', 'newtab'], saved, { fallback: 'current' });
  bindSelect('auto-icons-every', 'autoIconsEvery', ['tab', 'hour', 'day'], saved, { fallback: 'tab' });
  bindSelect('icon-quality', 'iconQuality', [128, 256, 512], saved, { fallback: 256, cast: Number });
  bindSearchEngine(saved);
  bindWallpaperControls();
  bindBackupControls();
  bindBackdropClose(dialog);
  return dialog;
}

export async function openSettings() {
  ready ??= mount().catch(error => { ready = undefined; throw error; });
  (await ready).showModal();
}
