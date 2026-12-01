function safeDecode(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function parseRoute(hash) {
  const raw = String(hash || '').trim().replace(/^#/, '');
  const trimmed = raw.replace(/^\/+|\/+$/g, '');
  if (!trimmed) {
    return { view: 'home' };
  }

  const parts = trimmed.split('/').map(safeDecode);
  const [section, first, second, third] = parts;

  if (section === 'key' && first) {
    if (second === 'bracketed' && parts.length === 3) {
      return { view: 'key', keyId: first, leadId: null, mode: 'bracketed' };
    }
    if (second === 'step' && third && parts.length === 4) {
      return { view: 'key', keyId: first, leadId: third, mode: 'interactive' };
    }
    if (parts.length === 2) {
      return { view: 'key', keyId: first, leadId: null, mode: 'interactive' };
    }
    return { view: 'key', keyId: first, leadId: null, mode: 'interactive' };
  }

  if (section === 'multi') {
    return { view: 'multi', keyId: first || null };
  }

  if (section === 'taxon' && first) {
    return { view: 'taxon', taxonId: first };
  }

  if (section === 'glossary' && first) {
    return { view: 'glossary', term: first };
  }

  if (section === 'about') {
    return { view: 'about' };
  }

  if (section === 'location') {
    return { view: 'location' };
  }

  if (section === 'search' && first) {
    return { view: 'search', query: first, all: second === 'all' };
  }

  if (section === 'keys') {
    return { view: 'search', scope: 'keys', query: first || '', all: Boolean(first && second === 'all') };
  }

  if (section === 'species') {
    return { view: 'search', scope: 'species', query: first || '', all: Boolean(first && second === 'all') };
  }

  return { view: 'home' };
}

export function formatRoute(route) {
  if (!route || route.view === 'home') {
    return '#/';
  }

  if (route.view === 'key' && route.keyId) {
    const keyPart = encodeURIComponent(String(route.keyId));
    if (route.mode === 'bracketed') {
      return `#/key/${keyPart}/bracketed`;
    }
    if (route.leadId) {
      return `#/key/${keyPart}/step/${encodeURIComponent(String(route.leadId))}`;
    }
    return `#/key/${keyPart}`;
  }

  if (route.view === 'multi') {
    return route.keyId ? `#/multi/${encodeURIComponent(String(route.keyId))}` : '#/multi';
  }

  if (route.view === 'taxon' && route.taxonId) {
    return `#/taxon/${encodeURIComponent(String(route.taxonId))}`;
  }

  if (route.view === 'glossary' && route.term) {
    return `#/glossary/${encodeURIComponent(String(route.term))}`;
  }

  if (route.view === 'about') {
    return '#/about';
  }

  if (route.view === 'location') {
    return '#/location';
  }

  if (route.view === 'search') {
    if (route.scope === 'keys' || route.scope === 'species') {
      const base = `#/${route.scope}`;
      if (!route.query) return base;
      const encoded = encodeURIComponent(String(route.query));
      return route.all ? `${base}/${encoded}/all` : `${base}/${encoded}`;
    }
    if (route.query) {
      const encoded = encodeURIComponent(String(route.query));
      return route.all ? `#/search/${encoded}/all` : `#/search/${encoded}`;
    }
  }

  return '#/';
}

export function routesEqual(a, b) {
  if (!a || !b || a.view !== b.view) return false;
  if (a.view === 'key') {
    return a.keyId === b.keyId && a.leadId === b.leadId && a.mode === b.mode;
  }
  if (a.view === 'multi') {
    return a.keyId === b.keyId;
  }
  if (a.view === 'taxon') {
    return a.taxonId === b.taxonId;
  }
  if (a.view === 'glossary') {
    return a.term === b.term;
  }
  if (a.view === 'search') {
    return (
      (a.scope || null) === (b.scope || null) &&
      a.query === b.query &&
      Boolean(a.all) === Boolean(b.all)
    );
  }
  return true;
}

export const HISTORY_STATE_KEY = '__vicfloraHistory';
export const HISTORY_STORAGE_KEY = 'vicflora-history-meta';

function getDefaultSessionStorage() {
  try {
    return globalThis.sessionStorage || null;
  } catch {
    return null;
  }
}

function createHistorySessionId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

// Tracks position within the browser's session history stack so in-app Back
// and Forward buttons (essential in standalone PWA mode) stay in sync with
// native browser history, link clicks, replaceState, and page reloads.
export function createHistoryTracker({
  historyObj = typeof window !== 'undefined' ? window.history : null,
  locationObj = typeof window !== 'undefined' ? window.location : null,
  storage = undefined
} = {}) {
  const store = storage === undefined ? getDefaultSessionStorage() : storage;

  let sessionId = null;
  let currentIndex = 0;
  let minIndex = 0;
  let maxIndex = 0;

  function readStorage() {
    if (!store) return null;
    try {
      const raw = store.getItem(HISTORY_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (
        parsed &&
        typeof parsed.sessionId === 'string' &&
        Number.isInteger(parsed.minIndex) &&
        Number.isInteger(parsed.maxIndex)
      ) {
        return parsed;
      }
    } catch {
      // Ignore malformed or restricted sessionStorage.
    }
    return null;
  }

  function writeStorage() {
    if (!store || !sessionId) return;
    try {
      store.setItem(HISTORY_STORAGE_KEY, JSON.stringify({ sessionId, minIndex, maxIndex }));
    } catch {
      // Ignore quota / private-mode storage errors.
    }
  }

  function readEntry() {
    const state = historyObj?.state;
    const entry = state && typeof state === 'object' ? state[HISTORY_STATE_KEY] : null;
    if (
      entry &&
      typeof entry === 'object' &&
      typeof entry.sessionId === 'string' &&
      Number.isInteger(entry.index)
    ) {
      return entry;
    }
    return null;
  }

  function buildState(index) {
    const prev = historyObj?.state && typeof historyObj.state === 'object' ? historyObj.state : {};
    return {
      ...prev,
      [HISTORY_STATE_KEY]: { sessionId, index }
    };
  }

  function stampCurrent(index, nextUrl = undefined) {
    if (!historyObj?.replaceState) return;
    const targetUrl = nextUrl !== undefined ? nextUrl : locationObj?.href || undefined;
    try {
      historyObj.replaceState(buildState(index), '', targetUrl);
    } catch {
      // Ignore SecurityError on restricted origins.
    }
  }

  const saved = readStorage();
  const initialEntry = readEntry();
  if (initialEntry && saved && initialEntry.sessionId === saved.sessionId) {
    sessionId = saved.sessionId;
    currentIndex = initialEntry.index;
    minIndex = Math.min(saved.minIndex, currentIndex);
    maxIndex = Math.max(saved.maxIndex, currentIndex);
  } else if (initialEntry) {
    sessionId = initialEntry.sessionId;
    currentIndex = initialEntry.index;
    minIndex = initialEntry.index;
    maxIndex = initialEntry.index;
  } else {
    sessionId = createHistorySessionId();
    currentIndex = 0;
    minIndex = 0;
    maxIndex = 0;
    stampCurrent(0);
  }
  writeStorage();

  function getState() {
    return {
      canGoBack: currentIndex > minIndex,
      canGoForward: currentIndex < maxIndex,
      currentIndex,
      minIndex,
      maxIndex
    };
  }

  function onNavigate() {
    const entry = readEntry();
    if (entry && entry.sessionId === sessionId) {
      currentIndex = entry.index;
      if (currentIndex < minIndex) minIndex = currentIndex;
      if (currentIndex > maxIndex) maxIndex = currentIndex;
    } else {
      currentIndex += 1;
      maxIndex = currentIndex;
      stampCurrent(currentIndex);
    }
    writeStorage();
    return getState();
  }

  function replaceUrl(nextUrl) {
    stampCurrent(currentIndex, nextUrl);
    return getState();
  }

  function pushUrl(nextUrl) {
    if (!historyObj?.pushState) return getState();
    currentIndex += 1;
    maxIndex = currentIndex;
    try {
      historyObj.pushState(buildState(currentIndex), '', nextUrl);
    } catch {
      // Ignore SecurityError on restricted origins.
    }
    writeStorage();
    return getState();
  }

  function canGoBack() {
    return currentIndex > minIndex;
  }

  function canGoForward() {
    return currentIndex < maxIndex;
  }

  function back() {
    if (!canGoBack()) return false;
    historyObj?.back?.();
    return true;
  }

  function forward() {
    if (!canGoForward()) return false;
    historyObj?.forward?.();
    return true;
  }

  return {
    getState,
    onNavigate,
    replaceUrl,
    pushUrl,
    canGoBack,
    canGoForward,
    back,
    forward
  };
}
