export const DEFAULT_PREFS = {
  theme: 'dark',
  fontScale: 'default',
  gridCols: 7,
  gridRows: 4,
  iconSize: 'standard',
  iconRadius: 'rounded',
  iconTarget: 'current',
  gridGap: 'tight',
  searchWidth: 'standard',
  hideSearch: false,
  searchTarget: 'current',
  focusSearch: false,
  showDots: true,
  showDock: true,
  dockSize: 'standard',
  dockGap: 'normal',
  lockLayout: false,
  nameHover: false,
  iconService: true,
  hoverScale: true,
  calmMotion: false
};

const options = {
  theme: ['dark', 'light', 'system'],
  fontScale: ['small', 'default', 'large'],
  iconSize: ['compact', 'standard', 'large'],
  iconRadius: ['square', 'rounded', 'circle'],
  iconTarget: ['current', 'newtab'],
  gridGap: ['tight', 'normal', 'roomy'],
  dockSize: ['compact', 'standard', 'large'],
  dockGap: ['tight', 'normal', 'roomy'],
  searchWidth: ['narrow', 'standard', 'wide'],
  searchTarget: ['current', 'newtab']
};

const ranges = {
  gridCols: [5, 8],
  gridRows: [3, 5]
};

export function readPrefs(saved = {}) {
  const prefs = { ...DEFAULT_PREFS };
  for (const [key, values] of Object.entries(options)) {
    if (values.includes(saved[key])) prefs[key] = saved[key];
  }
  for (const [key, [min, max]] of Object.entries(ranges)) {
    const value = Number(saved[key]);
    if (Number.isInteger(value)) prefs[key] = Math.min(max, Math.max(min, value));
  }
  prefs.hideSearch = saved.hideSearch === true;
  prefs.calmMotion = saved.calmMotion === true;
  prefs.nameHover = saved.nameHover === true;
  prefs.focusSearch = saved.focusSearch === true;
  prefs.lockLayout = saved.lockLayout === true;
  prefs.showDots = saved.showDots !== false;
  prefs.showDock = saved.showDock !== false;
  prefs.iconService = saved.iconService !== false;
  prefs.hoverScale = saved.hoverScale !== false;
  return prefs;
}

export function pageSizeFor(prefs) {
  return prefs.gridCols * prefs.gridRows;
}

export function applyNames(value) {
  document.getElementById('launch')?.classList.toggle('show-names', value === true);
}

export function applyPrefs(prefs) {
  const root = document.documentElement;
  const theme = prefs.theme === 'system'
    ? (window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
    : prefs.theme;
  const nextData = {
    theme,
    font: prefs.fontScale,
    icon: prefs.iconSize,
    radius: prefs.iconRadius,
    gap: prefs.gridGap,
    searchWidth: prefs.searchWidth,
    nameHover: String(prefs.nameHover),
    hideSearch: String(prefs.hideSearch),
    showDock: String(prefs.showDock),
    dockSize: prefs.dockSize,
    dockGap: prefs.dockGap,
    hoverScale: String(prefs.hoverScale)
  };
  for (const [key, value] of Object.entries(nextData)) {
    if (root.dataset[key] !== value) root.dataset[key] = value;
  }
  if (root.classList.contains('calm-motion') !== prefs.calmMotion) {
    root.classList.toggle('calm-motion', prefs.calmMotion);
  }
  const cols = String(prefs.gridCols);
  if (root.style.getPropertyValue('--grid-cols') !== cols) root.style.setProperty('--grid-cols', cols);
  const rows = String(prefs.gridRows);
  if (root.style.getPropertyValue('--grid-rows') !== rows) root.style.setProperty('--grid-rows', rows);
}

export const BUILT_IN_ENGINES = {
  google: { name: 'Google', icon: '../../assets/engines/google.svg', url: query => `https://www.google.com/search?q=${encodeURIComponent(query)}` },
  bing: { name: 'Bing', icon: '../../assets/engines/bing.png', url: query => `https://www.bing.com/search?q=${encodeURIComponent(query)}` },
  duckduckgo: { name: 'DuckDuckGo', icon: '../../assets/engines/duckduckgo.svg', url: query => `https://duckduckgo.com/?q=${encodeURIComponent(query)}` },
  baidu: { name: '百度', icon: '../../assets/engines/baidu.svg', url: query => `https://www.baidu.com/s?wd=${encodeURIComponent(query)}` }
};

export function usableTemplate(template) {
  if (typeof template !== 'string' || !template.includes('{q}')) return false;
  try {
    const url = new URL(template.replaceAll('{q}', 'test'));
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function prefersCalmMotion() {
  return Boolean(
    document.documentElement?.classList.contains('calm-motion')
    || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  );
}
