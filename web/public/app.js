import { createNavigatorFromData } from './modules/dichotomous.js';
import { MultiAccessSession, listMultiKeys } from './modules/multiaccess.js';
import {
  findGenusSpecies,
  findInfraspecificTaxa,
  findSoleInfraspecificProfile,
  formatEstablishmentNote,
  loadSpeciesIndex,
  resolveTaxonClassification,
  taxonUrlFromId
} from './modules/species.js';
import { Glossary } from './modules/glossary.js';
import { PhotoStore, formatBytes } from './modules/photos.js';
import { createDataStore, createOfflineManager, createRetryableLoader } from './modules/offline.js';
import {
  createBioregionMap,
  createLocationPickerMap,
  ensureBioregionsLoaded,
  formatLocationAreaLabel,
  formatLocationShortLabel,
  getLocationBioregionCodes,
  getLocationBioregionNames,
  locationTracker,
  normalizeRadiusKm
} from './modules/bioregions.js';
import { createHistoryTracker, parseRoute, formatRoute } from './modules/router.js';
import { createSearchIndex, searchUnified } from './modules/search.js';

const statusEl = document.querySelector('#status');
const aboutLink = document.querySelector('#about-link');
const historyNavElements = {
  backBtn: document.querySelector('#history-back-btn'),
  forwardBtn: document.querySelector('#history-forward-btn')
};
const historyTracker = createHistoryTracker();
const views = {
  home: document.querySelector('#view-home'),
  key: document.querySelector('#view-dichotomous'),
  multi: document.querySelector('#view-multi'),
  taxon: document.querySelector('#view-species'),
  glossary: document.querySelector('#view-glossary'),
  location: document.querySelector('#view-location'),
  about: document.querySelector('#view-about')
};

const locationElements = {
  headerLink: document.querySelector('#location-link'),
  headerLabel: document.querySelector('#location-link-label'),
  banner: document.querySelector('#location-banner'),
  bannerName: document.querySelector('#location-banner-name'),
  summary: document.querySelector('#location-current-summary'),
  coveredRegions: document.querySelector('#location-covered-regions'),
  gpsBtn: document.querySelector('#location-gps-btn'),
  clearBtn: document.querySelector('#location-clear-btn'),
  feedback: document.querySelector('#location-feedback'),
  mapHost: document.querySelector('#location-map-host'),
  radiusSlider: document.querySelector('#location-radius-slider'),
  regionSelect: document.querySelector('#location-region-select')
};

const searchElements = {
  shell: document.querySelector('#unified-search-shell'),
  input: document.querySelector('#unified-search'),
  clear: document.querySelector('#unified-search-clear'),
  cancel: document.querySelector('#unified-search-cancel'),
  results: document.querySelector('#unified-search-results')
};

const homeElements = {
  content: document.querySelector('#home-content'),
  dichCount: document.querySelector('#home-dich-count'),
  speciesCount: document.querySelector('#home-species-count'),
  multiDropdown: document.querySelector('#home-multi-dropdown'),
  multiCount: document.querySelector('#home-multi-count'),
  multiList: document.querySelector('#home-multi-list')
};

const dichElements = {
  header: document.querySelector('#dichotomous-header'),
  options: document.querySelector('#dichotomous-options'),
  result: document.querySelector('#dichotomous-result'),
  bracketed: document.querySelector('#dichotomous-bracketed'),
  modeButtons: document.querySelectorAll('[data-dich-mode]'),
  back: document.querySelector('#dichotomous-back'),
  restart: document.querySelector('#dichotomous-restart')
};

const multiElements = {
  select: document.querySelector('#multi-key-select'),
  summary: document.querySelector('#multi-summary'),
  characters: document.querySelector('#multi-characters'),
  states: document.querySelector('#multi-states'),
  statesHeading: document.querySelector('#multi-states-heading'),
  selections: document.querySelector('#multi-selections'),
  remaining: document.querySelector('#multi-remaining'),
  reset: document.querySelector('#multi-reset'),
  undo: document.querySelector('#multi-undo')
};

const speciesElements = {
  detail: document.querySelector('#species-detail'),
  rankBadge: document.querySelector('#species-rank-badge')
};

const glossaryElements = {
  detail: document.querySelector('#glossary-detail')
};

const offlineCoreStatusEl = document.querySelector('#offline-core-status');
const offlineControlsEl = document.querySelector('#offline-controls');
const appVersionEl = document.querySelector('#app-version');
const installAppBtn = document.querySelector('#install-app-btn');
const photosStatusEl = document.querySelector('#photos-status');
let deferredInstallPrompt = null;
let coreControlsHtml = '';
let photoControlsHtml = '';

const dataStore = createDataStore();
const photoStore = new PhotoStore();
let photoStatus = null;
let photoSyncProgress = null;
let photoSyncLastError = null;
let photoSyncQuotaExceeded = false;
let photoSyncSkippedReason = null;
let photoSyncClearing = false;
let activePhotoSyncController = null;
let activePhotoSyncPromise = null;
let activeUpdateCheckPromise = null;
let updateCheckState = { phase: 'idle', message: null };
let lastStatusUpdateAt = 0;
let lastAutoSyncAttemptAt = 0;
let lastPhotoCheckAt = 0;
let appBooted = false;
let dichControlsBound = false;
let multiControlsBound = false;
let statusOwnedByOffline = false;
let descriptionRenderSeq = 0;
let routeRenderSeq = 0;

let unifiedSearchIndex = null;
let multiKeyMetaList = [];
let dichKeyMetaById = new Map();

let dichNavigator = null;
let globalDichKeys = {};
let dichResult = null;
let resetDichStackOnNextNav = false;
const lastStepByKey = new Map();

let multiKeyList = [];
const multiSessions = new Map();
let multiSession = null;
let multiState = {
  currentCharacterId: null,
  currentKey: null,
  currentKeyInfo: null
};

let descriptions = {};
let classifications = [];
let taxonIndex = new Map();
let currentSpeciesId = null;
let glossary = null;
const glossaryPopover = document.querySelector('#gloss-popover');

let currentRoute = { view: 'home' };
let previousRoute = null;
let hasInAppHistory = false;
let searchTakeoverOpen = false;
let activeSearchScope = 'all';
let activeSearchIndex = -1;
let searchIgnoreLocationFilter = false;

const READY_MESSAGE = 'Ready to use offline. Add to Home Screen for easy access.';
const READY_INSTALLED_MESSAGE = 'Ready to use offline.';

function isRunningStandalone() {
  return Boolean(
    window.matchMedia?.('(display-mode: standalone)')?.matches ||
      navigator.standalone === true
  );
}

function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`);
}

function routesEqual(a, b) {
  return Boolean(a && b && formatRoute(a) === formatRoute(b));
}

function updateVersionBadge(manifest) {
  if (appVersionEl && manifest?.shellHash) {
    appVersionEl.textContent = `v${manifest.shellHash.slice(0, 7)}`;
  }
}

function setStatus(message, { managedByOffline = false } = {}) {
  statusOwnedByOffline = managedByOffline;
  if (statusEl) {
    statusEl.textContent = message || '';
  }
}

function getOfflineStatusMessage() {
  const offline = offlineManager.getState();
  if (offline.status === 'ready') {
    return isRunningStandalone() ? READY_INSTALLED_MESSAGE : READY_MESSAGE;
  }
  if (offline.status === 'unsupported') {
    return 'Keys loaded. Offline caching is unavailable in this browser.';
  }
  if (offline.status === 'offline-incomplete') {
    return 'Offline setup incomplete — reconnect to finish downloading keys for offline use.';
  }
  if (offline.status === 'failed') {
    return 'Offline download was interrupted — retrying automatically when connected…';
  }
  if (Number.isFinite(offline.loadedBytes) && Number.isFinite(offline.totalBytes) && offline.totalBytes > 0) {
    return `Downloading keys for offline use (${formatBytes(offline.loadedBytes)} / ${formatBytes(offline.totalBytes)})…`;
  }
  if (Number.isFinite(offline.cached) && Number.isFinite(offline.total) && offline.total > 0) {
    return `Downloading keys for offline use (${offline.cached}/${offline.total})…`;
  }
  return 'Downloading keys for offline use…';
}

function setOfflineStatus() {
  setStatus(getOfflineStatusMessage(), { managedByOffline: true });
}

function renderOfflineControls() {
  if (!offlineControlsEl) return;
  offlineControlsEl.innerHTML = `${coreControlsHtml}${photoControlsHtml}`;
}

function setCoreControls(html) {
  coreControlsHtml = html || '';
  renderOfflineControls();
}

function renderOfflineCoreStatus() {
  if (!offlineCoreStatusEl) return;
  const offline = offlineManager.getState();
  if (offline.status === 'ready') {
    if (offline.updating) {
      offlineCoreStatusEl.textContent = 'Downloading app & keys update… The app will reload once finished.';
      setCoreControls('<button type="button" class="secondary" disabled>Updating…</button>');
      return;
    }
    if (updateCheckState.phase === 'checking') {
      offlineCoreStatusEl.textContent = 'Checking for updates…';
      setCoreControls('<button type="button" class="secondary" disabled>Checking…</button>');
      return;
    }
    if (updateCheckState.phase === 'checking-photos') {
      offlineCoreStatusEl.textContent =
        photoSyncProgress && photoSyncProgress.phase !== 'done'
          ? 'App & keys are up to date. Downloading updated photos…'
          : 'App & keys are up to date. Checking photos…';
      setCoreControls('<button type="button" class="secondary" disabled>Checking…</button>');
      return;
    }
    offlineCoreStatusEl.textContent =
      updateCheckState.phase === 'done' && updateCheckState.message
        ? updateCheckState.message
        : 'Offline keys & descriptions ready.';
    setCoreControls('<button type="button" class="secondary" data-check-updates="true">Check for updates</button>');
    return;
  }
  if (offline.status === 'unsupported') {
    offlineCoreStatusEl.textContent =
      'Offline caching is unavailable in this browser (e.g. private browsing or an in-app browser). Open in Safari or Chrome to use offline.';
    setCoreControls('');
    return;
  }
  if (offline.status === 'installing' || offline.status === 'checking') {
    const progress =
      Number.isFinite(offline.loadedBytes) && Number.isFinite(offline.totalBytes) && offline.totalBytes > 0
        ? ` (${formatBytes(offline.loadedBytes)} / ${formatBytes(offline.totalBytes)})`
        : (Number.isFinite(offline.cached) && Number.isFinite(offline.total) && offline.total > 0
          ? ` (${offline.cached}/${offline.total})`
          : '');
    offlineCoreStatusEl.textContent = `Downloading keys & descriptions for offline use${progress}… Keep this app open with reception until finished.`;
    setCoreControls('');
    return;
  }
  offlineCoreStatusEl.textContent =
    offline.status === 'offline-incomplete'
      ? 'Offline keys & descriptions have not finished downloading yet. Reconnect to finish.'
      : 'Offline download was interrupted before finishing.';
  setCoreControls('<button type="button" class="secondary" data-offline-retry="true">Retry offline download</button>');
}

function isWaitingForCoreOffline() {
  const status = offlineManager.getState().status;
  return status !== 'ready' && status !== 'unsupported';
}

let lastOfflineStatus = null;
const offlineManager = createOfflineManager({
  dataStore,
  onStateChange(state) {
    const prevStatus = lastOfflineStatus;
    lastOfflineStatus = state.status;
    renderOfflineCoreStatus();
    renderPhotosStatus();
    if (appBooted && statusOwnedByOffline) {
      setOfflineStatus();
    }
    const wasSettled = prevStatus === 'ready' || prevStatus === 'unsupported';
    const isSettled = state.status === 'ready' || state.status === 'unsupported';
    if (state.status === 'ready') {
      retryMissingViewData({ retryIfInFlight: true });
    }
    if (appBooted && !wasSettled && isSettled && !photoStore.isDisabled()) {
      syncPhotosInBackground({ immediate: true });
    }
  }
});
lastOfflineStatus = offlineManager.getState().status;

function initInstallPrompt() {
  if (!installAppBtn) return;

  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    deferredInstallPrompt = event;
    installAppBtn.hidden = false;
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    installAppBtn.hidden = true;
    if (appBooted && statusOwnedByOffline) {
      setOfflineStatus();
    }
  });

  installAppBtn.addEventListener('click', async () => {
    const promptEvent = deferredInstallPrompt;
    if (!promptEvent) return;
    deferredInstallPrompt = null;
    installAppBtn.hidden = true;
    try {
      await promptEvent.prompt();
      await promptEvent.userChoice;
    } catch {
      // User dismissed or browser cancelled the install prompt.
    }
  });
}

function formatMeasurement(value) {
  if (!Number.isFinite(value)) return '';
  return Number(value).toLocaleString(undefined, {
    maximumFractionDigits: 2,
    minimumFractionDigits: Number.isInteger(Number(value)) ? 0 : 1
  });
}

// ---------------------------------------------------------------------------
// Data loaders (all backed by Cache Storage via dataStore)
// ---------------------------------------------------------------------------

async function loadGlossary() {
  try {
    const terms = await dataStore.readJson('glossary');
    glossary = new Glossary(terms);
    return terms;
  } catch (error) {
    console.warn('Could not load glossary:', error);
    return [];
  }
}

async function loadCoreData() {
  setStatus('Loading search index…');
  dataStore.loadManifest().then(updateVersionBadge).catch(() => {});
  const [searchIndexBundle, speciesIndexBundle, glossaryTerms] = await Promise.all([
    dataStore.readJson('searchIndex'),
    dataStore.readJson('speciesIndex'),
    loadGlossary()
  ]);

  taxonIndex = loadSpeciesIndex(speciesIndexBundle);
  unifiedSearchIndex = createSearchIndex(searchIndexBundle, taxonIndex, glossaryTerms);
  multiKeyMetaList = unifiedSearchIndex.multiAccessKeys;
  dichKeyMetaById = unifiedSearchIndex.dichKeyById;

  for (const cached of multiSessions.values()) {
    syncMultiSessionLocationFilter(cached.session);
  }
  if (dichNavigator) {
    syncDichNavigatorLocationFilter(dichNavigator);
  }

  renderHomeQuickStart();
  renderUnifiedSearch();
  if (currentRoute.view === 'multi' && multiSession) {
    renderMultiAll(multiSession);
  } else if (currentRoute.view === 'key' && dichNavigator) {
    renderDichotomousRoute(currentRoute, ++routeRenderSeq);
  }
  setOfflineStatus();
}

const dichLoader = createRetryableLoader(async () => {
  setStatus('Loading dichotomous keys…');
  const bundle = await dataStore.readJson('dichotomous');
  globalDichKeys = bundle.keys || {};
  setOfflineStatus();
});

function ensureDichotomousLoaded({ retryIfInFlight = false } = {}) {
  return dichLoader.run({ retryIfInFlight }).catch(error => {
    console.error(error);
    const msg =
      navigator.onLine === false
        ? 'Offline — dichotomous keys have not finished downloading yet. Reconnect to load.'
        : error.message;
    setStatus(msg);
    throw error;
  });
}

const multiLoader = createRetryableLoader(async () => {
  setStatus('Loading multi-access keys…');
  multiElements.summary.textContent = 'Loading multi-access keys…';
  const multiBundle = await dataStore.readJson('multi');
  multiKeyList = listMultiKeys(multiBundle.keys || {});
  if (multiKeyList.length) {
    populateMultiSelect(multiKeyList);
    bindMultiControls();
  } else {
    multiElements.summary.textContent = '';
  }
  setOfflineStatus();
});

function ensureMultiLoaded({ retryIfInFlight = false } = {}) {
  return multiLoader.run({ retryIfInFlight }).catch(error => {
    console.error(error);
    const msg =
      navigator.onLine === false
        ? 'Offline — multi-access keys have not finished downloading yet. Reconnect to load.'
        : error.message;
    multiElements.summary.textContent = msg;
    setStatus(msg);
    throw error;
  });
}

const descriptionsLoader = createRetryableLoader(async () => {
  const bundle = await dataStore.readJson('descriptions');
  descriptions = bundle.taxa || {};
  classifications = Array.isArray(bundle.classifications) ? bundle.classifications : [];
});

function ensureDescriptionsLoaded({ retryIfInFlight = false } = {}) {
  return descriptionsLoader.run({ retryIfInFlight }).catch(error => {
    console.warn('Could not load descriptions:', error);
  });
}

// ---------------------------------------------------------------------------
// Hash router
// ---------------------------------------------------------------------------

function updateHistoryNavButtons() {
  const { canGoBack, canGoForward } = historyTracker.getState();
  if (historyNavElements.backBtn) {
    historyNavElements.backBtn.disabled = !canGoBack;
  }
  if (historyNavElements.forwardBtn) {
    historyNavElements.forwardBtn.disabled = !canGoForward;
  }
}

function initHistoryNav() {
  historyNavElements.backBtn?.addEventListener('click', () => {
    historyTracker.back();
  });
  historyNavElements.forwardBtn?.addEventListener('click', () => {
    historyTracker.forward();
  });
  window.addEventListener('popstate', () => {
    historyTracker.onNavigate();
    updateHistoryNavButtons();
  });
  window.addEventListener('pageshow', () => {
    if (currentRoute.view !== 'search' && (searchTakeoverOpen || searchElements.input?.value)) {
      clearUnifiedSearch({ focus: false });
      searchElements.input?.blur();
    }
    updateHistoryNavButtons();
  });
  updateHistoryNavButtons();
}

function navigateTo(route, { replace = false } = {}) {
  const nextHash = formatRoute(route);
  const currentHash = window.location.hash || '#/';
  if (replace) {
    historyTracker.replaceUrl(nextHash);
    applyHashChange({ recordHistory: false });
    return;
  }
  if (currentHash === nextHash) {
    renderRoute(parseRoute(nextHash));
    return;
  }
  window.location.hash = nextHash;
}

function setActiveView(viewName) {
  document.body.classList.toggle('is-home', viewName === 'home');
  Object.entries(views).forEach(([name, section]) => {
    if (!section) return;
    section.classList.toggle('visible', name === viewName);
  });
  if (viewName !== 'home' && homeElements.multiDropdown) {
    homeElements.multiDropdown.open = false;
  }
  if (aboutLink) {
    aboutLink.classList.toggle('active', viewName === 'about');
  }
  if (locationElements.headerLink) {
    const isLocation = viewName === 'location';
    locationElements.headerLink.classList.toggle('active', isLocation);
    if (isLocation) {
      locationElements.headerLink.setAttribute('aria-current', 'page');
    } else {
      locationElements.headerLink.removeAttribute('aria-current');
    }
  }
  updateLocationBanner(locationTracker.getLocation(), viewName);
}

function applyHashChange({ recordHistory = true } = {}) {
  if (recordHistory) {
    historyTracker.onNavigate();
    updateHistoryNavButtons();
  }
  hideGlossaryTerm();
  const nextRoute = parseRoute(window.location.hash);
  if (recordHistory && !routesEqual(currentRoute, nextRoute)) {
    previousRoute = currentRoute;
    hasInAppHistory = true;
  }
  currentRoute = nextRoute;
  if (currentRoute.view === 'search') {
    activeSearchScope = currentRoute.scope || 'all';
    searchElements.input.value = currentRoute.query || '';
    searchIgnoreLocationFilter = Boolean(currentRoute.all);
    searchTakeoverOpen = true;
    activeSearchIndex = -1;
    renderUnifiedSearch();
    if (!currentRoute.query) {
      requestAnimationFrame(() => {
        if (currentRoute.view === 'search' && !searchElements.input.value) {
          searchElements.input.focus();
        }
      });
    } else if (document.activeElement === searchElements.input) {
      searchElements.input.blur();
    }
  } else {
    clearUnifiedSearch({ focus: false });
    if (document.activeElement === searchElements.input) {
      searchElements.input.blur();
    }
  }
  renderRoute(currentRoute);
}

async function renderRoute(route) {
  const seq = ++routeRenderSeq;
  setActiveView(route.view);
  if (route.view !== 'key') {
    resetDichStackOnNextNav = false;
  }

  if (route.view === 'home' || route.view === 'search') {
    renderUnifiedSearch();
    return;
  }
  if (route.view === 'about') {
    if (updateCheckState.phase === 'done') {
      updateCheckState = { phase: 'idle', message: null };
    }
    renderOfflineCoreStatus();
    refreshPhotoStatus();
    return;
  }
  if (route.view === 'location') {
    await renderLocationRoute(seq);
    return;
  }
  if (route.view === 'key') {
    await renderDichotomousRoute(route, seq);
    return;
  }
  if (route.view === 'multi') {
    await renderMultiRoute(route, seq);
    return;
  }
  if (route.view === 'taxon') {
    await renderTaxonRoute(route, seq);
    return;
  }
  if (route.view === 'glossary') {
    await renderGlossaryRoute(route, seq);
  }
}

// ---------------------------------------------------------------------------
// Unified instant search UI & Home quick-start
// ---------------------------------------------------------------------------

function formatTaxonCount(count) {
  if (!Number.isFinite(count)) return '';
  return `${count.toLocaleString()} ${count === 1 ? 'taxon' : 'taxa'}`;
}

function formatKeyCount(count) {
  if (!Number.isFinite(count)) return '';
  return `${count.toLocaleString()} ${count === 1 ? 'key' : 'keys'}`;
}

function getSingleActiveBioregionIndex(ctx = getActiveBioregionContext()) {
  if (!ctx || ctx.codes.length !== 1 || !Array.isArray(taxonIndex?.bioregionCodes)) return -1;
  return taxonIndex.bioregionCodes.indexOf(ctx.codes[0]);
}

function countVisibleDichotomousKeys(filterBit = 0) {
  const keys = unifiedSearchIndex?.dichotomousKeys || [];
  if (!filterBit) return keys.length;
  let count = 0;
  for (const entry of keys) {
    if (!entry.br || (entry.br & filterBit) !== 0) count += 1;
  }
  return count;
}

function countVisibleTaxa(filterBit = 0) {
  const taxa = unifiedSearchIndex?.taxa || [];
  if (!filterBit) return taxa.length;
  let count = 0;
  for (const entry of taxa) {
    if ((entry.br & filterBit) !== 0) count += 1;
  }
  return count;
}

function renderHomeQuickStart() {
  const ctx = getActiveBioregionContext();
  const isMultiRegionArea = Boolean(ctx && ctx.codes.length > 1);
  const regionIdx = getSingleActiveBioregionIndex(ctx);
  const filterBit = ctx ? ctx.bit : 0;

  if (homeElements.dichCount) {
    const dichCount = unifiedSearchIndex ? countVisibleDichotomousKeys(filterBit) : null;
    if (Number.isFinite(dichCount)) {
      homeElements.dichCount.textContent = formatKeyCount(dichCount);
      homeElements.dichCount.hidden = false;
    } else {
      homeElements.dichCount.textContent = '';
      homeElements.dichCount.hidden = true;
    }
  }

  if (homeElements.speciesCount) {
    const speciesCount = unifiedSearchIndex ? countVisibleTaxa(filterBit) : null;
    if (Number.isFinite(speciesCount)) {
      homeElements.speciesCount.textContent = formatTaxonCount(speciesCount);
      homeElements.speciesCount.hidden = false;
    } else {
      homeElements.speciesCount.textContent = '';
      homeElements.speciesCount.hidden = true;
    }
  }

  if (homeElements.multiCount) {
    if (multiKeyMetaList.length) {
      homeElements.multiCount.textContent = formatKeyCount(multiKeyMetaList.length);
      homeElements.multiCount.hidden = false;
    } else {
      homeElements.multiCount.textContent = '';
      homeElements.multiCount.hidden = true;
    }
  }

  if (!homeElements.multiList) return;
  if (!multiKeyMetaList.length) {
    homeElements.multiList.innerHTML = '<p class="muted home-dropdown-empty">No multi-access keys bundled.</p>';
    return;
  }
  homeElements.multiList.innerHTML = multiKeyMetaList
    .map(entry => {
      const count = isMultiRegionArea
        ? null
        : regionIdx >= 0 && Number.isFinite(entry.byRegion?.[regionIdx])
          ? entry.byRegion[regionIdx]
          : entry.entities;
      const countHtml = Number.isFinite(count)
        ? `<span class="quick-key-count">${escapeHtml(formatTaxonCount(count))}</span>`
        : '';
      return `
        <a class="quick-key-card home-dropdown-item" href="${escapeHtml(formatRoute({ view: 'multi', keyId: entry.id }))}">
          <strong>${escapeHtml(entry.title)}</strong>
          ${countHtml}
        </a>
      `;
    })
    .join('');
}

function formatRankBadge(rank) {
  if (!rank) return 'Taxon';
  const normalized = String(rank).toLowerCase();
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
}

function renderSearchGroup(title, itemsHtml, actionHtml = '') {
  return `
    <div class="search-group">
      <div class="search-group-header">
        <span>${escapeHtml(title)}</span>
        ${actionHtml}
      </div>
      <ul class="search-group-list" role="presentation">${itemsHtml}</ul>
    </div>
  `;
}

function updateActiveSearchHighlight() {
  const links = Array.from(searchElements.results.querySelectorAll('.search-result-item'));
  if (!links.length) {
    activeSearchIndex = -1;
    return;
  }
  if (activeSearchIndex >= links.length) activeSearchIndex = 0;
  if (activeSearchIndex < -1) activeSearchIndex = links.length - 1;
  links.forEach((el, idx) => {
    const active = idx === activeSearchIndex;
    el.classList.toggle('is-active', active);
    if (active) el.scrollIntoView({ block: 'nearest' });
  });
}

function syncSearchScopeChrome(isSearching) {
  const scope = isSearching ? activeSearchScope : 'all';
  if (scope === 'keys') {
    searchElements.input.placeholder = 'Search dichotomous keys';
    searchElements.input.setAttribute('aria-label', 'Search dichotomous keys');
  } else if (scope === 'species') {
    searchElements.input.placeholder = 'Search species';
    searchElements.input.setAttribute('aria-label', 'Search species and common names');
  } else {
    searchElements.input.placeholder = 'Search all Victorian flora';
    searchElements.input.setAttribute('aria-label', 'Search species, common names, keys, or glossary');
  }
}

function renderSearchLocationBannerHtml(userLoc, userAreaLabel, isLocationFiltered) {
  if (!userLoc) return '';
  const pinIcon = `
    <svg class="location-banner-icon" viewBox="0 0 20 20" width="15" height="15" aria-hidden="true">
      <path d="M10 2a5.5 5.5 0 0 0-5.5 5.5c0 4.05 5.5 10.5 5.5 10.5s5.5-6.45 5.5-10.5A5.5 5.5 0 0 0 10 2Zm0 7.5a2 2 0 1 1 0-4 2 2 0 0 1 0 4Z" fill="currentColor" />
    </svg>
  `;
  if (isLocationFiltered) {
    return `
      <div class="location-banner search-location-banner" role="region" aria-label="Search location filter">
        <div class="location-banner-info">
          ${pinIcon}
          <span>Filtering to <strong>${escapeHtml(userAreaLabel)}</strong></span>
        </div>
        <div class="location-banner-actions">
          <a href="#/location" class="location-banner-change">Change</a>
          <button type="button" class="secondary location-banner-clear" data-search-location-toggle="all">Show all Victoria</button>
        </div>
      </div>
    `;
  }
  if (searchIgnoreLocationFilter) {
    return `
      <div class="location-banner search-location-banner is-unfiltered" role="region" aria-label="Search location filter">
        <div class="location-banner-info">
          ${pinIcon}
          <span>Showing all Victoria</span>
        </div>
        <div class="location-banner-actions">
          <button type="button" class="secondary location-banner-clear" data-search-location-toggle="region">Filter to ${escapeHtml(userAreaLabel)}</button>
        </div>
      </div>
    `;
  }
  return '';
}

function renderDichKeyListItems(entries, { isMultiRegionSearch, activeRegionIdx }) {
  return entries
    .map(entry => {
      const showScope =
        entry.scope && entry.scope.toLowerCase() !== (entry.title || '').toLowerCase();
      const count = isMultiRegionSearch
        ? null
        : activeRegionIdx >= 0 && Number.isFinite(entry.byRegion?.[activeRegionIdx])
          ? entry.byRegion[activeRegionIdx]
          : entry.taxa;
      const badgeHtml = Number.isFinite(count)
        ? `<span class="result-badge result-badge--dich">${escapeHtml(formatTaxonCount(count))}</span>`
        : '';
      return `
        <li>
          <a class="search-result-item" role="option" href="${escapeHtml(formatRoute({ view: 'key', keyId: entry.id }))}">
            <span class="search-result-main">
              <span class="search-result-title">${escapeHtml(entry.title)}</span>
              ${showScope ? `<span class="search-result-sub">${escapeHtml(entry.scope)}</span>` : ''}
            </span>
            ${badgeHtml ? `<span class="search-result-badges">${badgeHtml}</span>` : ''}
          </a>
        </li>
      `;
    })
    .join('');
}

function renderUnifiedSearch() {
  const query = searchElements.input.value;
  const trimmed = query.trim();

  searchElements.clear.hidden = query.length === 0;

  const onSearchRoute = currentRoute.view === 'search';
  const isSearching = onSearchRoute || (trimmed.length >= 2 && searchTakeoverOpen);
  const wasSearching = document.body.classList.contains('is-searching');
  document.body.classList.toggle('is-searching', isSearching);
  if (searchElements.cancel) {
    searchElements.cancel.hidden = !isSearching;
  }
  syncSearchScopeChrome(isSearching);

  if (!isSearching) {
    searchElements.results.hidden = true;
    searchElements.results.innerHTML = '';
    searchElements.input.setAttribute('aria-expanded', 'false');
    activeSearchIndex = -1;
    return;
  }

  if (!wasSearching) {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  searchElements.results.hidden = false;
  searchElements.input.setAttribute('aria-expanded', 'true');

  if (!unifiedSearchIndex) {
    searchElements.results.innerHTML = '<p class="search-empty">Loading search index…</p>';
    return;
  }

  const userLoc = locationTracker.getLocation();
  const userAreaLabel = userLoc ? formatLocationAreaLabel(userLoc) : '';
  const activeBioregionCodes =
    userLoc && !searchIgnoreLocationFilter ? getLocationBioregionCodes(userLoc) : [];
  const isLocationFiltered = activeBioregionCodes.length > 0;
  const activeRegionIdx =
    activeBioregionCodes.length === 1 && Array.isArray(taxonIndex?.bioregionCodes)
      ? taxonIndex.bioregionCodes.indexOf(activeBioregionCodes[0])
      : -1;
  let activeFilterBit = 0;
  for (const code of activeBioregionCodes) {
    const bit = unifiedSearchIndex.bioregionBitByCode?.get(code) || 0;
    if (bit) activeFilterBit |= bit;
  }

  const locationBannerHtml = renderSearchLocationBannerHtml(userLoc, userAreaLabel, isLocationFiltered);

  if (trimmed.length < 2) {
    const blocks = [];
    if (locationBannerHtml) blocks.push(locationBannerHtml);

    if (activeSearchScope === 'keys' && trimmed.length === 0) {
      const visibleKeys = activeFilterBit
        ? unifiedSearchIndex.dichotomousKeys.filter(entry => !entry.br || (entry.br & activeFilterBit) !== 0)
        : unifiedSearchIndex.dichotomousKeys;
      const BROWSE_LIMIT = 50;
      const shownKeys = visibleKeys.slice(0, BROWSE_LIMIT);
      if (shownKeys.length) {
        const items = renderDichKeyListItems(shownKeys, {
          isMultiRegionSearch: activeBioregionCodes.length > 1,
          activeRegionIdx
        });
        blocks.push(
          renderSearchGroup(`Dichotomous Keys (${visibleKeys.length.toLocaleString()})`, items)
        );
        if (visibleKeys.length > BROWSE_LIMIT) {
          blocks.push(
            `<p class="search-browse-note">Showing ${BROWSE_LIMIT} of ${visibleKeys.length.toLocaleString()} keys — type above to filter by genus, family, common name, or key ID.</p>`
          );
        }
      } else {
        blocks.push('<p class="search-empty">No dichotomous keys available for this location.</p>');
      }
      searchElements.results.innerHTML = blocks.join('');
      activeSearchIndex = -1;
      return;
    }

    if (activeSearchScope === 'species' && trimmed.length === 0) {
      const visibleCount = countVisibleTaxa(activeFilterBit);
      const regionNote = isLocationFiltered ? ` in ${escapeHtml(userAreaLabel)}` : ' in Victoria';
      blocks.push(
        `<p class="search-empty">Type a scientific or common name to search ${visibleCount.toLocaleString()} taxa${regionNote} — e.g. <em>Acacia</em>, river red gum, buttercup.</p>`
      );
      searchElements.results.innerHTML = blocks.join('');
      activeSearchIndex = -1;
      return;
    }

    const shortHint =
      activeSearchScope === 'keys'
        ? 'Type at least 2 characters to search dichotomous keys.'
        : activeSearchScope === 'species'
          ? 'Type at least 2 characters to search species and common names.'
          : 'Type at least 2 characters to search species, common names, keys, or glossary.';
    blocks.push(`<div class="search-empty">${shortHint}</div>`);
    searchElements.results.innerHTML = blocks.join('');
    activeSearchIndex = -1;
    return;
  }

  const {
    multiAccessKeys,
    dichotomousKeys,
    taxa,
    glossaryTerms,
    filteredOutDichKeys,
    filteredOutTaxa
  } = searchUnified(unifiedSearchIndex, trimmed, {
    scope: activeSearchScope,
    multiLimit: 8,
    dichLimit: activeSearchScope === 'keys' ? 50 : 12,
    taxonLimit: activeSearchScope === 'species' ? 50 : 30,
    glossaryLimit: 10,
    bioregionCodes: activeBioregionCodes
  });

  const groups = [];
  if (locationBannerHtml) {
    groups.push(locationBannerHtml);
  }

  if (multiAccessKeys.length) {
    const items = multiAccessKeys
      .map(
        entry => `
          <li>
            <a class="search-result-item" role="option" href="${escapeHtml(formatRoute({ view: 'multi', keyId: entry.id }))}">
              <span class="search-result-main">
                <span class="search-result-title">${escapeHtml(entry.title)}</span>
              </span>
              <span class="search-result-badges">
                <span class="result-badge result-badge--multi">Multi-access</span>
              </span>
            </a>
          </li>
        `
      )
      .join('');
    groups.push(renderSearchGroup(`Multi-Access Keys (${multiAccessKeys.length})`, items));
  }

  if (dichotomousKeys.length) {
    const items = renderDichKeyListItems(dichotomousKeys, {
      isMultiRegionSearch: activeBioregionCodes.length > 1,
      activeRegionIdx
    });
    groups.push(renderSearchGroup(`Dichotomous Keys (${dichotomousKeys.length})`, items));
  }

  if (taxa.length) {
    const items = taxa
      .map(entry => {
        const subLabel =
          entry.vernacular && entry.matchedVernacular && entry.matchedVernacular !== entry.vernacular
            ? `${entry.vernacular} · ${entry.matchedVernacular}`
            : (entry.vernacular || entry.matchedVernacular || '');
        return `
          <li>
            <a class="search-result-item" role="option" href="${escapeHtml(formatRoute({ view: 'taxon', taxonId: entry.id }))}">
              <span class="search-result-main">
                <span class="search-result-title scientific_name">${escapeHtml(entry.name)}</span>
                ${subLabel ? `<span class="search-result-sub">${escapeHtml(subLabel)}</span>` : ''}
              </span>
              <span class="search-result-badges">
                ${entry.toKey ? '<span class="result-badge result-badge--has-key">Has key</span>' : ''}
                <span class="result-badge result-badge--taxon">${escapeHtml(formatRankBadge(entry.rank))}</span>
              </span>
            </a>
          </li>
        `;
      })
      .join('');

    groups.push(renderSearchGroup(`Taxa & Species (${taxa.length})`, items));
  } else if (userLoc && isLocationFiltered && (filteredOutTaxa > 0 || (filteredOutDichKeys > 0 && !dichotomousKeys.length))) {
    let headerLabel;
    let emptyMessage;
    if (filteredOutTaxa > 0 && filteredOutDichKeys > 0 && !dichotomousKeys.length) {
      headerLabel = 'Keys & Taxa (0)';
      emptyMessage = `No keys or taxa in ${escapeHtml(userAreaLabel)} matching “${escapeHtml(trimmed)}” (${filteredOutDichKeys} ${filteredOutDichKeys === 1 ? 'key' : 'keys'}, ${filteredOutTaxa} ${filteredOutTaxa === 1 ? 'taxon' : 'taxa'} in Victoria).`;
    } else if (filteredOutTaxa > 0) {
      headerLabel = 'Taxa & Species (0)';
      emptyMessage = `No taxa in ${escapeHtml(userAreaLabel)} matching “${escapeHtml(trimmed)}” (${filteredOutTaxa} in Victoria).`;
    } else {
      headerLabel = 'Dichotomous Keys (0)';
      emptyMessage = `No dichotomous keys in ${escapeHtml(userAreaLabel)} matching “${escapeHtml(trimmed)}” (${filteredOutDichKeys} in Victoria).`;
    }
    const emptyTaxaNote = `
      <div class="search-group">
        <div class="search-group-header">
          <span>${escapeHtml(headerLabel)}</span>
        </div>
        <p class="search-empty search-empty--filtered">
          ${emptyMessage}
          <button type="button" class="link search-empty-toggle" data-search-location-toggle="all">Show all Victoria</button>
        </p>
      </div>
    `;
    groups.push(emptyTaxaNote);
  }

  if (glossaryTerms.length) {
    const items = glossaryTerms
      .map(
        entry => `
          <li>
            <a class="search-result-item" role="option" href="${escapeHtml(formatRoute({ view: 'glossary', term: entry.name }))}">
              <span class="search-result-main">
                <span class="search-result-title">${escapeHtml(entry.name)}</span>
                ${entry.preview ? `<span class="search-result-sub">${escapeHtml(entry.preview)}</span>` : ''}
              </span>
              <span class="search-result-badges">
                <span class="result-badge result-badge--glossary">Glossary</span>
              </span>
            </a>
          </li>
        `
      )
      .join('');
    groups.push(renderSearchGroup(`Glossary (${glossaryTerms.length})`, items));
  }

  const hasResultGroups = locationBannerHtml ? groups.length > 1 : groups.length > 0;
  if (!hasResultGroups) {
    const noun =
      activeSearchScope === 'keys'
        ? 'dichotomous keys'
        : activeSearchScope === 'species'
          ? 'species or taxa'
          : 'keys, taxa, or glossary terms';
    const emptyHtml = `<p class="search-empty">No ${noun} matching “${escapeHtml(trimmed)}”.</p>`;
    searchElements.results.innerHTML = locationBannerHtml ? `${groups[0]}${emptyHtml}` : emptyHtml;
    activeSearchIndex = -1;
    return;
  }

  searchElements.results.innerHTML = groups.join('');
  activeSearchIndex = -1;
}

function buildSearchRoute(query, { scope = activeSearchScope, all = searchIgnoreLocationFilter } = {}) {
  const normalizedScope = scope === 'keys' || scope === 'species' ? scope : null;
  const trimmed = String(query || '').trim();
  if (normalizedScope) {
    return {
      view: 'search',
      scope: normalizedScope,
      query: trimmed,
      all: Boolean(trimmed && all)
    };
  }
  if (!trimmed) return null;
  return {
    view: 'search',
    query: trimmed,
    all: Boolean(all)
  };
}

function clearUnifiedSearch({ focus = false, keepScope = false } = {}) {
  searchElements.input.value = '';
  activeSearchIndex = -1;
  if (keepScope && (activeSearchScope === 'keys' || activeSearchScope === 'species')) {
    searchTakeoverOpen = true;
    searchIgnoreLocationFilter = false;
    if (currentRoute.view === 'search') {
      const updated = buildSearchRoute('', { scope: activeSearchScope, all: false });
      if (updated) {
        historyTracker.replaceUrl(formatRoute(updated));
        currentRoute = updated;
      }
    }
  } else {
    activeSearchScope = 'all';
    searchTakeoverOpen = false;
    searchIgnoreLocationFilter = false;
  }
  renderUnifiedSearch();
  if (focus) searchElements.input.focus();
}

function exitSearch() {
  searchElements.input.blur();
  if (currentRoute.view === 'search') {
    if (historyTracker.canGoBack()) {
      historyTracker.back();
    } else {
      navigateTo({ view: 'home' }, { replace: true });
    }
    return;
  }
  clearUnifiedSearch({ focus: false });
}

// Commits the final search query as a single history entry right before navigating
// to a chosen result, so Back returns to the search results without per-keystroke clutter.
function commitSearchAndNavigate(targetRoute) {
  if (routesEqual(currentRoute, targetRoute)) {
    clearUnifiedSearch({ focus: false });
    searchElements.input.blur();
    return;
  }
  const trimmed = searchElements.input.value.trim();
  if (trimmed.length >= 2) {
    const searchRoute = buildSearchRoute(trimmed, {
      scope: activeSearchScope,
      all: searchIgnoreLocationFilter
    });
    if (searchRoute) {
      const searchHash = formatRoute(searchRoute);
      if (currentRoute.view === 'search') {
        if (!routesEqual(currentRoute, searchRoute)) {
          historyTracker.replaceUrl(searchHash);
          currentRoute = searchRoute;
        }
      } else {
        historyTracker.pushUrl(searchHash);
        previousRoute = currentRoute;
        currentRoute = searchRoute;
        hasInAppHistory = true;
        updateHistoryNavButtons();
      }
    }
  } else if (currentRoute.view !== 'search') {
    clearUnifiedSearch({ focus: false });
  }
  searchElements.input.blur();
  navigateTo(targetRoute);
}

function initUnifiedSearch() {
  searchElements.input.addEventListener('input', () => {
    if (currentRoute.view === 'search') {
      searchTakeoverOpen = true;
    } else {
      searchTakeoverOpen = searchElements.input.value.trim().length >= 2;
    }
    renderUnifiedSearch();
  });

  searchElements.input.addEventListener('focus', () => {
    if (currentRoute.view === 'search' || searchElements.input.value.trim().length >= 2) {
      searchTakeoverOpen = true;
      renderUnifiedSearch();
    }
  });

  searchElements.input.addEventListener('keydown', event => {
    const links = Array.from(searchElements.results.querySelectorAll('.search-result-item'));
    if (event.key === 'ArrowDown' && links.length) {
      event.preventDefault();
      activeSearchIndex = activeSearchIndex < links.length - 1 ? activeSearchIndex + 1 : 0;
      updateActiveSearchHighlight();
      return;
    }
    if (event.key === 'ArrowUp' && links.length) {
      event.preventDefault();
      activeSearchIndex = activeSearchIndex > 0 ? activeSearchIndex - 1 : links.length - 1;
      updateActiveSearchHighlight();
      return;
    }
    if (event.key === 'Enter' && !searchElements.results.hidden && links.length) {
      event.preventDefault();
      const target = links[activeSearchIndex >= 0 ? activeSearchIndex : 0];
      const href = target?.getAttribute('href');
      if (href) {
        const parsed = parseRoute(href);
        if (parsed.view === 'key') resetDichStackOnNextNav = true;
        commitSearchAndNavigate(parsed);
      }
      return;
    }
    if (event.key === 'Escape') {
      if (searchTakeoverOpen || currentRoute.view === 'search') {
        event.preventDefault();
        exitSearch();
      } else if (searchElements.input.value) {
        event.preventDefault();
        clearUnifiedSearch({ focus: true });
      }
    }
  });

  searchElements.clear.addEventListener('click', () => {
    clearUnifiedSearch({ focus: true, keepScope: currentRoute.view === 'search' });
  });

  searchElements.cancel?.addEventListener('click', () => {
    exitSearch();
  });

  searchElements.results.addEventListener('click', event => {
    const toggleBtn = event.target.closest('[data-search-location-toggle]');
    if (toggleBtn) {
      event.preventDefault();
      event.stopPropagation();
      searchIgnoreLocationFilter = toggleBtn.dataset.searchLocationToggle === 'all';
      if (currentRoute.view === 'search') {
        const trimmed = searchElements.input.value.trim();
        const updatedRoute = buildSearchRoute(trimmed, {
          scope: activeSearchScope,
          all: searchIgnoreLocationFilter
        });
        if (updatedRoute) {
          historyTracker.replaceUrl(formatRoute(updatedRoute));
          currentRoute = updatedRoute;
        }
      }
      renderUnifiedSearch();
      return;
    }
    const changeLink = event.target.closest('.location-banner-change');
    if (changeLink) {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
        return;
      }
      event.preventDefault();
      commitSearchAndNavigate({ view: 'location' });
      return;
    }
    const link = event.target.closest('.search-result-item');
    if (link) {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
        return;
      }
      event.preventDefault();
      const href = link.getAttribute('href');
      if (href) {
        const parsed = parseRoute(href);
        if (parsed.view === 'key') resetDichStackOnNextNav = true;
        commitSearchAndNavigate(parsed);
      }
    }
  });

  document.addEventListener('click', event => {
    const clearTrigger = event.target.closest('[data-clear-search="true"]');
    if (clearTrigger) {
      clearUnifiedSearch();
    }
  });
}

// ---------------------------------------------------------------------------
// Dichotomous key view
// ---------------------------------------------------------------------------

function itemLabel(item, via) {
  if (!item) return '';
  const name = item.name || '';
  const viaName = via ? ` → ${via.name || ''}` : '';
  const key = item.toKey || via?.toKey;
  return `${name}${viaName}${key ? ` (see key ${key})` : ''}`;
}

async function renderDichotomousRoute(route, seq) {
  const meta = dichKeyMetaById.get(route.keyId);
  if (!dichLoader.isCompleted()) {
    dichElements.header.innerHTML = `<strong>${escapeHtml(meta?.title || `Key ${route.keyId}`)}</strong>`;
    dichElements.options.hidden = false;
    dichElements.bracketed.hidden = true;
    dichElements.options.innerHTML = '<p class="muted">Loading dichotomous key…</p>';
    dichElements.result.classList.remove('visible');
    dichElements.result.innerHTML = '';
  }

  try {
    await ensureDichotomousLoaded();
  } catch {
    if (seq !== routeRenderSeq) return;
    dichElements.options.innerHTML =
      '<p>Could not load dichotomous keys. <button type="button" class="secondary" data-offline-retry="true">Retry</button></p>';
    return;
  }
  if (seq !== routeRenderSeq) return;

  if (!globalDichKeys[route.keyId]) {
    dichNavigator = null;
    dichElements.header.innerHTML = `<strong>Key ${escapeHtml(route.keyId)} not found</strong>`;
    dichElements.options.hidden = false;
    dichElements.bracketed.hidden = true;
    dichElements.options.innerHTML =
      '<p>That key ID is not in the bundled dataset. <a href="#/">Return home</a> or try searching above.</p>';
    dichElements.result.classList.remove('visible');
    dichElements.result.innerHTML = '';
    return;
  }

  const shouldResetStack =
    resetDichStackOnNextNav ||
    Boolean(
      previousRoute &&
        previousRoute.view !== 'key' &&
        dichNavigator &&
        dichNavigator.currentKeyId !== route.keyId
    );
  resetDichStackOnNextNav = false;

  try {
    if (!dichNavigator) {
      dichNavigator = createNavigatorFromData(globalDichKeys, route.keyId);
    } else {
      dichNavigator.navigateToKey(route.keyId, { resetStack: shouldResetStack });
    }
    syncDichNavigatorLocationFilter(dichNavigator);

    if (route.mode !== 'bracketed') {
      const targetLeadId = route.leadId || dichNavigator.rootNodeId;
      const ok = dichNavigator.goToLead(targetLeadId);
      if (!ok) {
        dichNavigator.resetCurrentKey();
      }
      if (dichNavigator.currentNodeId !== dichNavigator.effectiveRootNodeId) {
        lastStepByKey.set(route.keyId, dichNavigator.currentNodeId);
      } else {
        lastStepByKey.delete(route.keyId);
      }
    } else {
      const remembered = lastStepByKey.get(route.keyId);
      if (remembered) {
        dichNavigator.goToLead(remembered);
      } else {
        dichNavigator.resetCurrentKey();
      }
    }
  } catch (error) {
    setStatus(error.message);
    return;
  }

  bindDichotomousControls();
  renderDichotomous(route.mode);
  if (route.mode !== 'bracketed' && previousRoute?.keyId !== route.keyId) {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }
}

function formatDichotomousDepth(header, mode) {
  if (mode === 'bracketed') {
    return `Depth ${header.depth}`;
  }
  return `Depth ${header.depth} · Step ${header.step}`;
}

function renderDichotomousEmptyLocationNotice(bioregionName) {
  return `
    <div class="location-empty-notice">
      <p>0 taxa remaining in <strong>${escapeHtml(bioregionName)}</strong> (available elsewhere in Victoria).</p>
      <button type="button" class="secondary" data-clear-location="true">Clear location</button>
    </div>
  `;
}

function renderDichotomous(mode) {
  if (!dichNavigator) return;
  dichResult = null;
  const header = dichNavigator.getHeader();
  const depthText = formatDichotomousDepth(header, mode);
  dichElements.header.innerHTML = `
    <strong>${escapeHtml(header.keyTitle)}</strong>
    <small class="dich-depth">${escapeHtml(depthText)}</small>
  `;

  dichElements.modeButtons.forEach(button => {
    const isCurrent =
      (button.dataset.dichMode === 'bracketed' && mode === 'bracketed') ||
      (button.dataset.dichMode === 'interactive' && mode !== 'bracketed');
    button.setAttribute('aria-pressed', String(isCurrent));
  });

  dichElements.options.innerHTML = '';
  dichElements.result.classList.remove('visible');
  dichElements.result.innerHTML = '';

  const bracketed = mode === 'bracketed';
  dichElements.options.hidden = bracketed;
  dichElements.bracketed.hidden = !bracketed;
  if (bracketed) {
    renderBracketed();
    return;
  }
  dichElements.bracketed.innerHTML = '';

  const options = dichNavigator.getOptions();
  if (options.length === 0) {
    const ctx = getActiveBioregionContext();
    if (ctx && dichNavigator.getUnfilteredOptionsCount() > 0) {
      dichElements.options.innerHTML = renderDichotomousEmptyLocationNotice(ctx.name);
    } else {
      dichElements.options.innerHTML = '<p>No leads available. Use back or restart.</p>';
    }
    return;
  }

  options.forEach((option, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'dich-option';
    button.dataset.index = index;
    const countHtml =
      Number.isFinite(option.taxaCount) && option.taxaCount > 0
        ? `<span class="dich-option-count">${escapeHtml(formatTaxonCount(option.taxaCount))}</span>`
        : '';
    button.innerHTML = `
      <span class="dich-option-body">
        <strong>${index + 1}. ${option.lead.text}</strong>
        ${option.item ? `<span class="dich-option-item">${escapeHtml(itemLabel(option.item, option.via))}</span>` : ''}
      </span>
      ${countHtml}
    `;
    button.addEventListener('click', () => handleDichotomousChoice(index));
    annotateGlossary(button.querySelector('strong'));
    dichElements.options.appendChild(button);
  });
}

const LEAD_MARKS = ['', '′', '″', '‴'];

function renderBracketed() {
  const { couplets, numberByNode, currentNodeId, pathNodeIds } = dichNavigator.getBracketed();
  const onPath = new Set(pathNodeIds);
  const list = dichElements.bracketed;
  list.innerHTML = '';

  if (couplets.length === 0) {
    const ctx = getActiveBioregionContext();
    dichElements.bracketed.hidden = true;
    dichElements.options.hidden = false;
    dichElements.options.innerHTML = ctx
      ? renderDichotomousEmptyLocationNotice(ctx.name)
      : '<p>No leads available in this key.</p>';
    return;
  }

  couplets.forEach(couplet => {
    const li = document.createElement('li');
    li.className = 'couplet';
    li.id = `couplet-${couplet.number}`;
    li.classList.toggle('on-path', onPath.has(couplet.nodeId));
    li.classList.toggle('current', couplet.nodeId === currentNodeId && couplets.length > 1);

    couplet.leads.forEach((lead, index) => {
      const row = document.createElement('div');
      row.className = 'lead';

      const label = document.createElement('span');
      label.className = 'lead-number';
      label.textContent = `${couplet.number}${LEAD_MARKS[index] ?? String.fromCharCode(97 + index)}`;
      if (index === 0 && couplet.parentNumber) {
        const from = document.createElement('button');
        from.type = 'button';
        from.className = 'link from';
        from.dataset.goto = couplet.parentNumber;
        from.setAttribute('aria-label', `Back to couplet ${couplet.parentNumber}`);
        from.textContent = `(${couplet.parentNumber})`;
        label.append(' ', from);
      }

      const text = document.createElement('span');
      text.className = 'lead-text';
      text.innerHTML = lead.text;
      annotateGlossary(text);

      const dest = document.createElement('span');
      dest.className = 'lead-dest';
      if (lead.goto) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'link';
        button.dataset.goto = lead.goto;
        button.textContent = `→ ${lead.goto}`;
        dest.append(button);
      } else if (lead.item) {
        const keyTarget = lead.item.toKey || lead.via?.toKey;
        const labelText = lead.via
          ? `${lead.item.name} → ${lead.via.name}`
          : lead.item.name || '';

        if (keyTarget) {
          const link = document.createElement('a');
          link.className = 'taxon link';
          link.href = formatRoute({ view: 'key', keyId: String(keyTarget), mode: 'bracketed' });
          link.title = `Open key ${keyTarget}`;
          link.textContent = `${labelText} ›`;
          dest.append(link);
        } else {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'taxon link scientific_name';
          button.title = `Show ${labelText}`;
          button.textContent = labelText;
          button.addEventListener('click', () => {
            setCurrentCouplet(couplet.number);
            showResult(lead.item, lead.via, { fromCouplet: couplet.number });
          });
          dest.append(button);
        }
      }

      row.append(label, text, dest);
      li.append(row);
    });
    list.append(li);
  });

  const current = numberByNode.get(currentNodeId);
  if (current > 1) {
    scrollToCouplet(current, { flash: false, smooth: false, markCurrent: true });
  } else {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }
}

function setCurrentCouplet(number) {
  const target = document.getElementById(`couplet-${number}`);
  if (!target) return null;
  for (const el of dichElements.bracketed.querySelectorAll('.couplet.current')) {
    if (el !== target) el.classList.remove('current');
  }
  target.classList.add('current');
  return target;
}

function scrollToCouplet(number, { flash = true, smooth = true, markCurrent = true } = {}) {
  const target = markCurrent ? setCurrentCouplet(number) : document.getElementById(`couplet-${number}`);
  if (!target) return;
  target.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
  if (flash) {
    target.classList.remove('flash');
    void target.offsetWidth;
    target.classList.add('flash');
  }
}

function showResult(item, via = null, { fromCouplet = null } = {}) {
  dichResult = { item, via };
  dichElements.result.classList.add('visible');
  const nextKey = item.toKey || via?.toKey;
  const baseTaxonId = via?.taxonId || item.taxonId;
  const baseEntry = baseTaxonId ? taxonIndex.get(baseTaxonId) : null;
  const keylessGenusSpecies =
    !via && !nextKey && baseEntry?.rank === 'GENUS' ? findGenusSpecies(taxonIndex, baseEntry) : [];
  const soleGenusSpecies = keylessGenusSpecies.length === 1 ? keylessGenusSpecies[0] : null;
  const taxonId = soleGenusSpecies ? soleGenusSpecies.id : baseTaxonId;
  const lines = [];

  if (nextKey) {
    const href = formatRoute({ view: 'key', keyId: String(nextKey) });
    lines.push(
      `<h3><a class="link" href="${escapeHtml(href)}">${escapeHtml(item.name || 'Result')}</a></h3>`
    );
  } else if (taxonId) {
    const href = formatRoute({ view: 'taxon', taxonId });
    lines.push(
      `<h3><a class="link scientific_name" href="${escapeHtml(href)}">${escapeHtml(item.name || 'Result')}</a></h3>`
    );
  } else {
    lines.push(`<h3>${escapeHtml(item.name || 'Result')}</h3>`);
  }

  if (via) {
    lines.push(`<p>Represented in Victoria by <strong>${escapeHtml(via.name || '')}</strong>.</p>`);
  } else if (soleGenusSpecies) {
    const soleHref = formatRoute({ view: 'taxon', taxonId: soleGenusSpecies.id });
    lines.push(
      `<p>Represented in Victoria by <a class="link scientific_name" href="${escapeHtml(soleHref)}"><strong>${escapeHtml(soleGenusSpecies.name)}</strong></a>.</p>`
    );
  }
  lines.push('<div class="taxon-description"></div>');

  if (keylessGenusSpecies.length > 1) {
    const genusSpeciesHtml = buildGenusSpeciesHtml(baseEntry);
    if (genusSpeciesHtml) lines.push(genusSpeciesHtml);
  }

  if (nextKey) {
    const href = formatRoute({ view: 'key', keyId: String(nextKey) });
    lines.push(
      `<p><a class="btn-link btn-secondary" href="${escapeHtml(href)}">Continue in key ${escapeHtml(nextKey)} →</a></p>`
    );
  }
  if (taxonId) {
    const href = formatRoute({ view: 'taxon', taxonId });
    lines.push(`<p><a href="${escapeHtml(href)}">Open full taxon profile →</a></p>`);
  }
  const itemUrl = item.taxonId ? taxonUrlFromId(item.taxonId) : item.url;
  const viaUrl = via?.taxonId
    ? taxonUrlFromId(via.taxonId)
    : via?.url || (soleGenusSpecies ? taxonUrlFromId(soleGenusSpecies.id) : null);
  const viaLabel = via?.name || soleGenusSpecies?.name || '';
  if (itemUrl) {
    lines.push(`<p><a href="${escapeHtml(itemUrl)}" target="_blank" rel="noopener">Open VicFlora entry</a></p>`);
  }
  if (viaUrl) {
    lines.push(
      `<p><a href="${escapeHtml(viaUrl)}" target="_blank" rel="noopener">Open VicFlora entry for ${escapeHtml(viaLabel)}</a></p>`
    );
  }
  if (fromCouplet != null) {
    lines.push(
      `<p class="result-back-couplet"><button type="button" class="secondary" data-back-to-couplet="${escapeHtml(fromCouplet)}">↑ Back to couplet ${escapeHtml(fromCouplet)}</button></p>`
    );
  }

  dichElements.result.innerHTML = lines.join('');
  fillDescription(dichElements.result.querySelector('.taxon-description'), taxonId);
  dichElements.result.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function handleDichotomousChoice(index) {
  if (!dichNavigator) return;
  const options = dichNavigator.getOptions();
  const chosen = options[index];
  if (!chosen) return;

  const { lead, item, via } = chosen;
  const linkedKeyId = item?.toKey || via?.toKey;
  if (linkedKeyId && globalDichKeys[String(linkedKeyId)]) {
    navigateTo({ view: 'key', keyId: String(linkedKeyId), mode: 'interactive', leadId: null });
    return;
  }
  if (item) {
    showResult(item, via);
    return;
  }

  const leadId = String(dichNavigator.resolveNextLeadId(lead.id));
  navigateTo({ view: 'key', keyId: dichNavigator.currentKeyId, mode: 'interactive', leadId });
}

function bindDichotomousControls() {
  if (dichControlsBound) return;
  dichControlsBound = true;

  dichElements.back.addEventListener('click', () => {
    if (!dichNavigator || currentRoute.view !== 'key') return;
    if (currentRoute.mode === 'bracketed') {
      if (hasInAppHistory) {
        window.history.back();
      } else {
        navigateTo({ view: 'home' });
      }
      return;
    }

    const parentLeadId = dichNavigator.getParentLeadId();
    if (parentLeadId) {
      const isRoot =
        parentLeadId === dichNavigator.rootNodeId ||
        parentLeadId === dichNavigator.effectiveRootNodeId;
      const targetRoute = {
        view: 'key',
        keyId: currentRoute.keyId,
        mode: 'interactive',
        leadId: isRoot ? null : String(parentLeadId)
      };
      if (previousRoute && routesEqual(previousRoute, targetRoute)) {
        window.history.back();
      } else {
        navigateTo(targetRoute);
      }
      return;
    }

    if (hasInAppHistory) {
      window.history.back();
    } else {
      setStatus('Already at the start of this key.');
    }
  });

  dichElements.modeButtons.forEach(button => {
    button.addEventListener('click', () => {
      if (currentRoute.view !== 'key') return;
      const targetMode = button.dataset.dichMode === 'bracketed' ? 'bracketed' : 'interactive';
      if (targetMode === currentRoute.mode) return;
      const leadId =
        targetMode === 'interactive' ? lastStepByKey.get(currentRoute.keyId) || null : null;
      navigateTo(
        { view: 'key', keyId: currentRoute.keyId, mode: targetMode, leadId },
        { replace: true }
      );
    });
  });

  dichElements.bracketed.addEventListener('click', event => {
    const target = event.target.closest('button[data-goto]');
    if (target) {
      scrollToCouplet(target.dataset.goto, { flash: true, smooth: true, markCurrent: true });
    }
  });

  dichElements.result.addEventListener('click', event => {
    const backBtn = event.target.closest('button[data-back-to-couplet]');
    if (backBtn) {
      scrollToCouplet(backBtn.dataset.backToCouplet, { flash: true, smooth: true, markCurrent: true });
    }
  });

  dichElements.restart.addEventListener('click', () => {
    if (currentRoute.view !== 'key') return;
    lastStepByKey.delete(currentRoute.keyId);
    dichResult = null;
    if (currentRoute.leadId) {
      navigateTo({ view: 'key', keyId: currentRoute.keyId, mode: currentRoute.mode, leadId: null });
    } else if (dichNavigator) {
      dichNavigator.resetCurrentKey();
      renderDichotomous(currentRoute.mode);
    }
  });
}

// ---------------------------------------------------------------------------
// Multi-access key view
// ---------------------------------------------------------------------------

function populateMultiSelect(list) {
  multiElements.select.innerHTML = '';
  list.forEach(entry => {
    const option = document.createElement('option');
    option.value = entry.id;
    const label = entry.title || entry.id;
    option.textContent = `${label} (${entry.entities} taxa)`;
    multiElements.select.appendChild(option);
  });
  return list;
}

function resolveMultiKeyInfo(requestedId) {
  if (!multiKeyList.length) return null;
  if (!requestedId) return multiKeyList[0];
  return (
    multiKeyList.find(entry => entry.id === requestedId) ||
    multiKeyList.find(entry => `key-${entry.id}-complete.json` === requestedId) ||
    null
  );
}

async function renderMultiRoute(route, seq) {
  try {
    await ensureMultiLoaded();
  } catch {
    return;
  }
  if (seq !== routeRenderSeq) return;

  const keyInfo = resolveMultiKeyInfo(route.keyId);
  if (!keyInfo) {
    multiElements.summary.innerHTML = `<strong>Multi-access key not found.</strong> <a href="#/">Return home</a>`;
    multiElements.characters.innerHTML = '';
    multiElements.states.innerHTML = '';
    if (multiElements.statesHeading) multiElements.statesHeading.textContent = 'States';
    multiElements.selections.innerHTML = '';
    multiElements.remaining.innerHTML = '';
    return;
  }

  if (!route.keyId || route.keyId !== keyInfo.id) {
    navigateTo({ view: 'multi', keyId: keyInfo.id }, { replace: true });
    return;
  }

  let cached = multiSessions.get(keyInfo.id);
  if (!cached) {
    cached = {
      session: new MultiAccessSession(keyInfo.data),
      currentCharacterId: null
    };
    multiSessions.set(keyInfo.id, cached);
  }

  syncMultiSessionLocationFilter(cached.session);
  multiSession = cached.session;
  multiState.currentKey = keyInfo.id;
  multiState.currentKeyInfo = keyInfo;
  multiState.currentCharacterId = cached.currentCharacterId;
  multiElements.select.value = keyInfo.id;
  renderMultiAll(multiSession);
}

function renderMultiSummary(session, keyInfo) {
  const ctx = getActiveBioregionContext();
  const totalTaxa = session.totalAvailableTaxa();
  const remaining = session.possibleTaxa.size;
  const progress = totalTaxa ? Math.round(((totalTaxa - remaining) / totalTaxa) * 100) : 0;
  const taxaLabel = ctx
    ? `${totalTaxa} taxa in ${escapeHtml(ctx.name)}`
    : `${keyInfo.entities} taxa`;
  multiElements.summary.innerHTML = `
    <strong>${escapeHtml(keyInfo.title)}</strong><br/>
    ${taxaLabel} · ${keyInfo.characters} characters<br/>
    Remaining: ${remaining} (${progress}% filtered)
  `;
}

function renderMultiCharacters(session) {
  const characters = session.getRelevantCharacters();
  multiElements.characters.innerHTML = '';

  characters.forEach(char => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = session.getCharacterDisplayName(char.id);
    if (char.type === 2) {
      button.dataset.type = 'numeric';
    }
    button.addEventListener('click', () => {
      multiState.currentCharacterId = char.id;
      const cached = multiSessions.get(multiState.currentKey);
      if (cached) cached.currentCharacterId = char.id;
      renderMultiStates(session, char.id);
    });
    multiElements.characters.appendChild(button);
  });

  if (characters.length === 0) {
    multiElements.characters.innerHTML = '<p>No more useful characters. Review remaining taxa.</p>';
  }
}

function renderMultiStates(session, characterId) {
  const states = session.getStatesByCharacter(characterId);
  multiElements.states.innerHTML = '';
  const baseCharacter = session.getCharacterById(characterId);
  const characterName = session.getCharacterDisplayName(characterId);
  const statesCard = multiElements.states.closest('.card');
  if (multiElements.statesHeading) {
    multiElements.statesHeading.textContent = characterName;
  }

  if (baseCharacter?.type === 2) {
    const selection = session.getSelection(characterId);
    const range = session.getMeasurementRange(characterId);

    const container = document.createElement('div');
    container.className = 'numeric-character';

    if (range) {
      const rangeInfo = document.createElement('p');
      rangeInfo.className = 'numeric-range';
      rangeInfo.textContent = `Observed range: ${formatMeasurement(range.min)} – ${formatMeasurement(range.max)} (${range.count} taxa scored)`;
      container.appendChild(rangeInfo);
    }

    const form = document.createElement('form');
    form.className = 'numeric-form';

    const label = document.createElement('label');
    label.textContent = 'Enter value:';

    const input = document.createElement('input');
    input.type = 'number';
    input.step = 'any';
    input.placeholder = 'Enter measurement';
    if (selection?.type === 'numeric' && Number.isFinite(selection.value)) {
      input.value = selection.value;
    }

    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.textContent = 'Apply';

    label.appendChild(input);
    form.append(label, submit);
    container.appendChild(form);

    form.addEventListener('submit', event => {
      event.preventDefault();
      const value = parseFloat(input.value);
      if (!Number.isFinite(value)) {
        setStatus(`Enter a numeric value for ${characterName}.`);
        input.focus();
        return;
      }
      const result = session.applyNumericSelection(characterId, value);
      setStatus(`Selected ${characterName}: ${formatMeasurement(value)}. Eliminated ${result.eliminated} taxa.`);
      renderMultiAll(session);
    });

    multiElements.states.appendChild(container);
    statesCard?.classList.add('active');

    if (range) {
      input.min = String(range.min);
      input.max = String(range.max);
    }

    requestAnimationFrame(() => {
      input.focus({ preventScroll: false });
    });
    return;
  }

  if (!states.length) {
    multiElements.states.innerHTML = '<p>No states to choose for this character.</p>';
    statesCard?.classList.remove('active');
    return;
  }

  states.forEach(state => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = state.name || `State ${state.id}`;
    button.addEventListener('click', () => {
      const result = session.chooseState(characterId, state.id);
      setStatus(`Selected ${characterName}: ${state.name || state.id}. Eliminated ${result.eliminated} taxa.`);
      renderMultiAll(session);
    });
    multiElements.states.appendChild(button);
  });

  statesCard?.classList.add('active');

  requestAnimationFrame(() => {
    const topOffset = statesCard?.getBoundingClientRect().top ?? 0;
    if (Math.abs(topOffset) > 20) {
      statesCard?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    const firstButton = multiElements.states.querySelector('button');
    if (firstButton) {
      firstButton.focus({ preventScroll: true });
    }
  });
}

function renderMultiSelections(session) {
  const selections = session.selections();
  multiElements.selections.innerHTML = '';
  if (!selections.length) {
    multiElements.selections.innerHTML = '<li>No selections yet.</li>';
    return;
  }
  selections.forEach(selection => {
    const li = document.createElement('li');
    if (selection.type === 'numeric') {
      li.textContent = `${selection.characterName}: ${formatMeasurement(selection.value)}`;
    } else {
      li.textContent = `${selection.characterName}: ${selection.stateName}`;
    }
    multiElements.selections.appendChild(li);
  });
}

function renderMultiRemaining(session) {
  const { total, sample } = session.remainingTaxa();
  multiElements.remaining.innerHTML = '';

  if (total === 0) {
    const ctx = getActiveBioregionContext();
    const unfiltered = ctx ? session.unfilteredRemainingCount() : 0;
    if (ctx && unfiltered > 0) {
      const notice = document.createElement('div');
      notice.className = 'location-empty-notice';
      notice.innerHTML = `
        <p>0 taxa remaining in <strong>${escapeHtml(ctx.name)}</strong> (${unfiltered} elsewhere in Victoria).</p>
        <button type="button" class="secondary" data-clear-location="true">Clear location</button>
      `;
      multiElements.remaining.appendChild(notice);
      return;
    }
  }

  const summary = document.createElement('p');
  const count = document.createElement('strong');
  count.textContent = String(total);
  summary.append(count, ' taxa remaining.');
  multiElements.remaining.appendChild(summary);

  if (!sample.length) {
    return;
  }

  const list = document.createElement('ol');
  sample.forEach(taxon => {
    const item = document.createElement('li');
    const taxonId = taxon.taxonId;
    if (taxonId && taxonIndex.has(taxonId)) {
      const link = document.createElement('a');
      link.className = 'link scientific_name';
      link.href = formatRoute({ view: 'taxon', taxonId });
      link.textContent = taxon.name;
      item.appendChild(link);
    } else if (taxonId) {
      const link = document.createElement('a');
      link.href = taxon.url || taxonUrlFromId(taxonId);
      link.textContent = taxon.name;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      item.appendChild(link);
    } else if (taxon.url) {
      const link = document.createElement('a');
      link.href = taxon.url;
      link.textContent = taxon.name;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      item.appendChild(link);
    } else {
      item.textContent = taxon.name;
    }
    list.appendChild(item);
  });
  multiElements.remaining.appendChild(list);
}

function renderMultiAll(session) {
  if (!session || !multiState.currentKey) return;
  renderMultiSummary(session, multiState.currentKeyInfo);
  renderMultiCharacters(session);
  if (multiState.currentCharacterId) {
    renderMultiStates(session, multiState.currentCharacterId);
  } else {
    multiElements.states.innerHTML = '';
    if (multiElements.statesHeading) multiElements.statesHeading.textContent = 'States';
    multiElements.states.closest('.card')?.classList.remove('active');
  }
  renderMultiSelections(session);
  renderMultiRemaining(session);
}

function bindMultiControls() {
  if (multiControlsBound) return;
  multiControlsBound = true;

  multiElements.select.addEventListener('change', event => {
    const id = event.target.value;
    if (!id) return;
    navigateTo({ view: 'multi', keyId: id });
  });

  multiElements.reset.addEventListener('click', () => {
    if (!multiSession) return;
    multiSession.reset();
    multiState.currentCharacterId = null;
    const cached = multiSessions.get(multiState.currentKey);
    if (cached) cached.currentCharacterId = null;
    renderMultiAll(multiSession);
  });

  multiElements.undo.addEventListener('click', () => {
    if (!multiSession) return;
    const undone = multiSession.undoLastSelection?.();
    if (!undone) {
      setStatus('No selections to undo.');
      return;
    }
    multiState.currentCharacterId = undone.characterId;
    const cached = multiSessions.get(multiState.currentKey);
    if (cached) cached.currentCharacterId = undone.characterId;

    const characterName = multiSession.getCharacterDisplayName
      ? multiSession.getCharacterDisplayName(undone.characterId)
      : (multiSession.getCharacterById?.(undone.characterId)?.name || undone.characterId);

    let removedLabel;
    if (undone.selection?.type === 'numeric') {
      removedLabel = formatMeasurement(undone.selection.value);
    } else {
      const state = multiSession.getStatesByCharacter(undone.characterId).find(s => s.id === undone.selection?.value);
      removedLabel = state?.name || undone.selection?.value;
    }

    renderMultiAll(multiSession);
    setStatus(`Removed ${characterName}: ${removedLabel}.`);
  });
}

// ---------------------------------------------------------------------------
// Descriptions, photos, bioregions & taxon profile view
// ---------------------------------------------------------------------------

const INFRASPECIFIC_RANK_LABELS = {
  SUBSPECIES: 'subspecies',
  VARIETY: 'variety',
  FORM: 'form'
};

function extractNotesHtml(html) {
  if (!html) return '';
  const wrapper = document.createElement('div');
  wrapper.innerHTML = html;
  return Array.from(wrapper.querySelectorAll('.notes'))
    .map(node => node.innerHTML)
    .join('');
}

const photoLightboxEl = document.querySelector('#photo-lightbox');
const lightboxState = {
  items: [],
  index: 0,
  displayName: '',
  returnFocusEl: null
};

function mediaKindLabel(kind) {
  return kind === 'drawing' ? 'Illustration' : 'Photo';
}

function fitLightboxImage() {
  if (!photoLightboxEl || photoLightboxEl.hidden) return;
  const stage = photoLightboxEl.querySelector('.photo-lightbox-stage');
  const img = photoLightboxEl.querySelector('.photo-lightbox-img');
  if (!stage || !img || !img.naturalWidth || !img.naturalHeight) return;

  const style = window.getComputedStyle(stage);
  const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
  const padY = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
  const availW = Math.max(1, stage.clientWidth - padX);
  const availH = Math.max(1, stage.clientHeight - padY);

  const scale = Math.min(availW / img.naturalWidth, availH / img.naturalHeight);
  img.style.width = `${Math.max(1, Math.floor(img.naturalWidth * scale))}px`;
  img.style.height = `${Math.max(1, Math.floor(img.naturalHeight * scale))}px`;
}

function renderLightboxItem() {
  if (!photoLightboxEl || !lightboxState.items.length) return;
  const item = lightboxState.items[lightboxState.index];
  if (!item) return;

  const speciesEl = photoLightboxEl.querySelector('.photo-lightbox-species');
  const switchEl = photoLightboxEl.querySelector('.photo-lightbox-switch');
  const img = photoLightboxEl.querySelector('.photo-lightbox-img');
  const captionEl = photoLightboxEl.querySelector('.photo-lightbox-caption');
  const creditEl = photoLightboxEl.querySelector('.photo-lightbox-credit');

  const label = mediaKindLabel(item.kind);
  speciesEl.textContent = lightboxState.displayName || '';

  if (lightboxState.items.length > 1) {
    switchEl.hidden = false;
    switchEl.innerHTML = '';
    lightboxState.items.forEach((entry, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = mediaKindLabel(entry.kind);
      btn.className = idx === lightboxState.index ? 'active' : '';
      btn.setAttribute('aria-pressed', idx === lightboxState.index ? 'true' : 'false');
      btn.addEventListener('click', event => {
        event.stopPropagation();
        if (lightboxState.index !== idx) {
          lightboxState.index = idx;
          renderLightboxItem();
        }
      });
      switchEl.append(btn);
    });
  } else {
    switchEl.hidden = true;
    switchEl.innerHTML = '';
  }

  img.classList.remove('is-loaded');
  img.style.width = '';
  img.style.height = '';
  img.classList.toggle('is-drawing', item.kind === 'drawing');
  img.alt = `${lightboxState.displayName || 'Species'} ${label.toLowerCase()}`;
  img.src = item.src;

  if (item.caption) {
    captionEl.textContent = item.caption;
    captionEl.hidden = false;
  } else {
    captionEl.textContent = '';
    captionEl.hidden = true;
  }
  creditEl.textContent = `${label}: ${item.attribution}`;

  if (img.complete && img.naturalWidth) {
    img.classList.add('is-loaded');
    requestAnimationFrame(fitLightboxImage);
  }
}

function openPhotoLightbox(items, startIndex, displayName, triggerEl) {
  if (!photoLightboxEl || !items.length) return;
  hideGlossaryTerm();
  lightboxState.items = items;
  lightboxState.index = Math.max(0, Math.min(startIndex, items.length - 1));
  lightboxState.displayName = displayName || '';
  lightboxState.returnFocusEl = triggerEl || document.activeElement;

  photoLightboxEl.hidden = false;
  document.body.classList.add('lightbox-open');
  renderLightboxItem();
  photoLightboxEl.querySelector('.photo-lightbox-close')?.focus();
}

function closePhotoLightbox() {
  if (!photoLightboxEl || photoLightboxEl.hidden) return;
  photoLightboxEl.hidden = true;
  document.body.classList.remove('lightbox-open');
  const img = photoLightboxEl.querySelector('.photo-lightbox-img');
  if (img) {
    img.removeAttribute('src');
    img.style.width = '';
    img.style.height = '';
  }
  const focusTarget = lightboxState.returnFocusEl;
  lightboxState.items = [];
  lightboxState.returnFocusEl = null;
  if (focusTarget && focusTarget.isConnected && typeof focusTarget.focus === 'function') {
    focusTarget.focus();
  }
}

function initPhotoLightbox() {
  if (!photoLightboxEl) return;
  const closeBtn = photoLightboxEl.querySelector('.photo-lightbox-close');
  const stage = photoLightboxEl.querySelector('.photo-lightbox-stage');
  const img = photoLightboxEl.querySelector('.photo-lightbox-img');

  closeBtn?.addEventListener('click', closePhotoLightbox);
  stage?.addEventListener('click', closePhotoLightbox);
  img?.addEventListener('load', () => {
    img.classList.add('is-loaded');
    fitLightboxImage();
  });

  window.addEventListener('resize', fitLightboxImage);
  document.addEventListener('keydown', event => {
    if (photoLightboxEl.hidden) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closePhotoLightbox();
    } else if (event.key === 'ArrowRight' && lightboxState.items.length > 1) {
      event.preventDefault();
      lightboxState.index = (lightboxState.index + 1) % lightboxState.items.length;
      renderLightboxItem();
    } else if (event.key === 'ArrowLeft' && lightboxState.items.length > 1) {
      event.preventDefault();
      lightboxState.index = (lightboxState.index - 1 + lightboxState.items.length) % lightboxState.items.length;
      renderLightboxItem();
    }
  });
}

function createPhotoFigure(source, displayName, onOpenFullscreen) {
  if (!source) return null;
  const label = mediaKindLabel(source.kind);
  const figure = document.createElement('figure');
  figure.className = source.kind === 'drawing' ? 'taxon-photo taxon-photo--drawing' : 'taxon-photo';
  figure.dataset.photoKey = source.key || '';
  figure.dataset.photoShard = source.shard != null ? String(source.shard) : '';
  figure.dataset.photoKind = source.kind || 'photo';
  figure.dataset.photoOffline = source.offline ? 'true' : 'false';

  if (source.deferred) {
    if (source.constrained && source.onlineUrl && navigator.onLine !== false) {
      const note = document.createElement('p');
      note.className = 'taxon-photo-offline-note';
      note.innerHTML = `${label} paused on low-data connection. <button type="button" class="link" data-load-remote-photo="true">Load</button>`;
      figure.append(note);
      return figure;
    }
    const note = document.createElement('p');
    note.className = 'taxon-photo-offline-note';
    note.textContent = `${label} available once synced offline.`;
    figure.append(note);
    return figure;
  }

  if (!source.src) return null;

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'taxon-photo-trigger';
  trigger.setAttribute('aria-label', `View ${displayName || 'species'} ${label.toLowerCase()} full screen`);

  const img = document.createElement('img');
  img.src = source.src;
  img.alt = `${displayName || 'Species'} ${label.toLowerCase()}`;
  img.loading = 'lazy';
  img.decoding = 'async';

  const markLoaded = () => {
    figure.classList.remove('is-loading');
    figure.classList.add('is-loaded');
  };
  if (img.complete && img.naturalWidth > 0) {
    markLoaded();
  } else {
    figure.classList.add('is-loading');
    img.addEventListener('load', markLoaded, { once: true });
  }

  trigger.append(img);
  trigger.addEventListener('click', () => onOpenFullscreen(source, trigger));

  const caption = document.createElement('figcaption');
  caption.className = 'taxon-photo-credit';
  caption.textContent = `${label}: ${source.attribution}`;

  img.addEventListener('error', () => {
    source.failed = true;
    figure.classList.remove('is-loading');
    if (!source.offline) {
      const msg = navigator.onLine === false ? `${label} unavailable offline.` : `Could not load ${label.toLowerCase()}.`;
      figure.innerHTML = `<p class="taxon-photo-offline-note">${msg}</p>`;
    } else {
      figure.remove();
    }
  });

  figure.append(trigger);
  if (source.caption) {
    const legend = document.createElement('p');
    legend.className = 'taxon-photo-caption';
    legend.textContent = source.caption;
    figure.append(legend);
  }
  figure.append(caption);
  return figure;
}

async function resolveTaxonMedia(primaryId, fallbackId, options) {
  let sources = await photoStore.getMediaSources(primaryId, options).catch(() => []);
  if (!sources.length && fallbackId) {
    sources = await photoStore.getMediaSources(fallbackId, options).catch(() => []);
  }
  return sources;
}

function createMediaGallery(sources, displayName) {
  const wrapper = document.createElement('div');
  wrapper.className = sources.length > 1 ? 'taxon-media taxon-media--pair' : 'taxon-media';

  const openFromGallery = (clickedSource, triggerEl) => {
    const viewable = sources.filter(s => s.src && !s.deferred && !s.failed);
    const idx = Math.max(0, viewable.findIndex(s => s.key === clickedSource.key && s.kind === clickedSource.kind));
    openPhotoLightbox(viewable, idx, displayName, triggerEl);
  };

  for (const source of sources) {
    const figure = createPhotoFigure(source, displayName, openFromGallery);
    if (figure) wrapper.append(figure);
  }
  return wrapper.childElementCount ? wrapper : null;
}

async function attachTaxonPhoto(container, token, { allowRemote = true, forceRemote = false } = {}) {
  const primaryId = container.dataset.photoPrimaryId;
  const fallbackId = container.dataset.photoFallbackId || null;
  const displayName = container.dataset.photoDisplayName || 'Species photo';
  if (!primaryId) return;

  const sources = await resolveTaxonMedia(primaryId, fallbackId, { allowRemote, forceRemote });
  if (!container.isConnected || container.dataset.renderToken !== token) return;

  const existing = container.querySelector('.taxon-media');
  if (!sources.length) {
    container.dataset.photoState = photoStore.index ? 'none' : 'pending';
    return;
  }

  const allOffline = sources.every(s => s.offline);
  const anyDeferred = sources.some(s => s.deferred);
  container.dataset.photoState = allOffline ? 'offline' : (anyDeferred ? 'deferred' : 'remote');

  // Don't replace an already-rendered offline gallery with the exact same keys.
  if (existing) {
    const existingFigs = Array.from(existing.querySelectorAll('.taxon-photo'));
    const sameOffline =
      existingFigs.length === sources.length &&
      existingFigs.every(
        (fig, i) => fig.dataset.photoOffline === 'true' && fig.dataset.photoKey === (sources[i].key || '')
      );
    if (sameOffline) return;
  }

  const gallery = createMediaGallery(sources, displayName);
  if (!gallery) return;

  if (existing) {
    existing.replaceWith(gallery);
  } else {
    // Only remove the "No description bundled" placeholder when an actual image is rendered.
    const hasRenderedImage = sources.some(s => s.src && !s.deferred);
    if (hasRenderedImage) {
      const noDescNote = container.querySelector(':scope > p.no-description-note');
      if (noDescNote) {
        noDescNote.remove();
      } else if (
        container.children.length === 1 &&
        container.firstElementChild?.classList.contains('muted')
      ) {
        container.innerHTML = '';
      }
    }
    const vernEl = container.querySelector('.vernacular');
    if (vernEl) vernEl.after(gallery);
    else container.prepend(gallery);
  }
}

async function attachBioregionMap(container, taxonBioregions, token) {
  if (!container) return;
  const distEl = container.querySelector('.distribution-habitat');
  const hasProseRegions = Boolean(distEl?.querySelector('.region'));
  if (!taxonBioregions && !hasProseRegions) return;

  const data = await ensureBioregionsLoaded(() => dataStore.readResponse('bioregions'));
  if (!data || !container.isConnected || container.dataset.renderToken !== token) return;
  if (container.querySelector('.bioregion-map-card')) return;

  const mapCard = createBioregionMap(data, taxonBioregions, { proseContainer: distEl });
  if (!mapCard) return;

  if (distEl) {
    distEl.classList.add('has-bioregion-map');
    distEl.replaceChildren(mapCard);
  } else {
    const noDescNote = container.querySelector(':scope > p.no-description-note');
    if (noDescNote) {
      noDescNote.remove();
    } else if (
      container.children.length === 1 &&
      container.firstElementChild?.classList.contains('muted')
    ) {
      container.innerHTML = '';
    }

    const section = document.createElement('div');
    section.className = 'distribution-habitat has-bioregion-map';
    section.append(mapCard);

    const anchorEl = container.querySelector('.notes, .species-notes, .classification, .infraspecific-taxa');
    if (anchorEl) anchorEl.before(section);
    else container.append(section);
  }
}

const ESTABLISHMENT_NOTE_RANKS = new Set(['SPECIES', 'SUBSPECIES', 'VARIETY', 'FORM', 'CULTIVAR']);

function attachEstablishmentNote(container, est, rank) {
  if (!container) return;
  if (rank && !ESTABLISHMENT_NOTE_RANKS.has(rank)) return;
  const text = formatEstablishmentNote(est);
  if (!text) return;

  const p = document.createElement('p');
  p.className = 'establishment-note';
  p.textContent = text;

  const existingNotes = container.querySelector('.notes');
  if (existingNotes) {
    existingNotes.prepend(p);
    return;
  }

  const section = document.createElement('div');
  section.className = 'notes';
  section.append(p);

  const anchorEl = container.querySelector('.species-notes, .classification, .infraspecific-taxa');
  if (anchorEl) anchorEl.before(section);
  else container.append(section);
}

function createClassificationSection(items, currentTaxonId) {
  if (!Array.isArray(items) || !items.length) return null;
  const section = document.createElement('div');
  section.className = 'classification';
  const list = document.createElement('dl');
  list.className = 'classification-list';
  list.innerHTML = items
    .map(item => {
      const valueHtml =
        item.id && item.id !== currentTaxonId && taxonIndex.has(item.id)
          ? `<a class="link" href="${escapeHtml(formatRoute({ view: 'taxon', taxonId: item.id }))}">${escapeHtml(item.name)}</a>`
          : escapeHtml(item.name);
      return `<dt>${escapeHtml(item.label)}</dt><dd>${valueHtml}</dd>`;
    })
    .join('');
  section.append(list);
  return section;
}

async function fillDescription(container, taxonId, { showClassification = false } = {}) {
  if (!container || !taxonId) return;
  const token = String(++descriptionRenderSeq);
  container.dataset.renderToken = token;

  await ensureDescriptionsLoaded();
  if (!container.isConnected || container.dataset.renderToken !== token) return;

  const entry = taxonIndex.get(taxonId);
  const taxon = descriptions[taxonId];
  const soleChild = findSoleInfraspecificProfile(taxonIndex, taxonId, descriptions);
  const primaryPhotoId = soleChild ? soleChild.entry.id : taxonId;
  const fallbackPhotoId = soleChild ? taxonId : '';
  const displayName = soleChild
    ? soleChild.entry.name
    : (entry?.name || 'Species photo');
  const classificationItems = showClassification
    ? resolveTaxonClassification(taxon, classifications)
    : [];
  const resolvedClassification =
    classificationItems.length || !showClassification || !soleChild
      ? classificationItems
      : resolveTaxonClassification(soleChild.taxon, classifications);

  container.dataset.photoPrimaryId = primaryPhotoId;
  container.dataset.photoFallbackId = fallbackPhotoId;
  container.dataset.photoDisplayName = displayName;

  if (soleChild) {
    const vernacular = entry?.vernacular || soleChild.entry.vernacular;
    const rankLabel = INFRASPECIFIC_RANK_LABELS[soleChild.entry.rank] || 'infraspecific taxon';
    const parentNotes = extractNotesHtml(taxon?.html);
    const childHref = formatRoute({ view: 'taxon', taxonId: soleChild.entry.id });
    container.innerHTML = `
      ${vernacular ? `<p class="vernacular">${escapeHtml(vernacular)}</p>` : ''}
      <p class="sole-infraspecific-note">Only 1 ${rankLabel} in Victoria — showing <a class="link scientific_name" href="${escapeHtml(childHref)}">${escapeHtml(soleChild.entry.name)}</a></p>
      ${soleChild.taxon.html}
      ${parentNotes ? `<div class="species-notes">${parentNotes}</div>` : ''}
    `;
    for (const link of container.querySelectorAll('a[data-taxon]')) {
      if (!taxonIndex.has(link.dataset.taxon)) {
        link.removeAttribute('data-taxon');
      } else {
        link.setAttribute('href', formatRoute({ view: 'taxon', taxonId: link.dataset.taxon }));
      }
    }
    annotateGlossary(container);
    attachEstablishmentNote(container, soleChild.taxon.est || taxon?.est || null, soleChild.entry.rank);
    const classificationEl = createClassificationSection(resolvedClassification, taxonId);
    if (classificationEl) container.append(classificationEl);
    attachBioregionMap(container, soleChild.taxon.bioregions || taxon?.bioregions || null, token);
    attachTaxonPhoto(container, token);
    return;
  }

  const children = findInfraspecificTaxa(taxonIndex, taxonId);
  const vernacular = entry?.vernacular;
  if (taxon?.html || children.length) {
    container.innerHTML = taxon?.html
      ? `
        ${vernacular ? `<p class="vernacular">${escapeHtml(vernacular)}</p>` : ''}
        ${taxon.html}
      `
      : (vernacular ? `<p class="vernacular">${escapeHtml(vernacular)}</p>` : '');
    for (const link of container.querySelectorAll('a[data-taxon]')) {
      if (!taxonIndex.has(link.dataset.taxon)) {
        link.removeAttribute('data-taxon');
      } else {
        link.setAttribute('href', formatRoute({ view: 'taxon', taxonId: link.dataset.taxon }));
      }
    }
    annotateGlossary(container);
    attachEstablishmentNote(container, taxon?.est || null, entry?.rank);
    const classificationEl = createClassificationSection(resolvedClassification, taxonId);
    if (classificationEl) container.append(classificationEl);
    if (children.length) {
      const section = document.createElement('div');
      section.className = 'infraspecific-taxa';
      const list = document.createElement('ul');
      list.className = 'key-links';
      list.innerHTML = children
        .map(child => {
          const href = formatRoute({ view: 'taxon', taxonId: child.id });
          return `<li><a class="link scientific_name" href="${escapeHtml(href)}">${escapeHtml(child.name)}</a></li>`;
        })
        .join('');
      section.appendChild(list);
      container.appendChild(section);
    }
  } else {
    container.innerHTML = '<p class="muted no-description-note">No description bundled for this taxon.</p>';
    attachEstablishmentNote(container, taxon?.est || null, entry?.rank);
    const classificationEl = createClassificationSection(resolvedClassification, taxonId);
    if (classificationEl) container.append(classificationEl);
  }

  attachBioregionMap(container, taxon?.bioregions || null, token);
  attachTaxonPhoto(container, token);
}

function getKeyTitle(keyId) {
  const id = String(keyId);
  return dichKeyMetaById.get(id)?.title || globalDichKeys[id]?.title || `Key ${id}`;
}

function formatAppearsInKeyLabel(keyId) {
  const title = getKeyTitle(keyId);
  return /^key\b/i.test(title) ? title : `Key to ${title}`;
}

function buildGenusSpeciesHtml(entry) {
  if (!entry || entry.rank !== 'GENUS') return '';
  const allSpecies = findGenusSpecies(taxonIndex, entry);
  if (!allSpecies.length) return '';

  const ctx = getActiveBioregionContext();
  const visibleSpecies = ctx
    ? findGenusSpecies(taxonIndex, entry, { bioregionCodes: ctx.codes })
    : allSpecies;

  const heading = ctx
    ? `Species in ${escapeHtml(ctx.name)} (${visibleSpecies.length})`
    : `Species (${visibleSpecies.length})`;

  if (!visibleSpecies.length && ctx) {
    return `
      <div class="genus-species-section">
        <h4>${heading}</h4>
        <div class="location-empty-notice">
          <p>No species recorded in <strong>${escapeHtml(ctx.name)}</strong> (${allSpecies.length} elsewhere in Victoria).</p>
          <button type="button" class="secondary" data-clear-location="true">Clear location</button>
        </div>
      </div>
    `;
  }

  const itemsHtml = visibleSpecies
    .map(sp => {
      const href = formatRoute({ view: 'taxon', taxonId: sp.id });
      const vern = sp.vernacular
        ? ` <span class="genus-species-vernacular">${escapeHtml(sp.vernacular)}</span>`
        : '';
      return `<li><a class="link scientific_name" href="${escapeHtml(href)}">${escapeHtml(sp.name)}</a>${vern}</li>`;
    })
    .join('');

  return `
    <div class="genus-species-section">
      <h4>${heading}</h4>
      <ul class="key-links genus-species-list">${itemsHtml}</ul>
    </div>
  `;
}

function refreshActiveGenusSpecies() {
  if (currentRoute.view !== 'taxon' || !currentSpeciesId) return;
  const entry = taxonIndex.get(currentSpeciesId);
  if (!entry || entry.rank !== 'GENUS') return;
  const existing = speciesElements.detail.querySelector('.genus-species-section');
  const nextHtml = buildGenusSpeciesHtml(entry);
  if (existing) {
    if (nextHtml) {
      existing.outerHTML = nextHtml;
    } else {
      existing.remove();
    }
  } else if (nextHtml) {
    speciesElements.detail.insertAdjacentHTML('beforeend', nextHtml);
  }
}

async function renderTaxonRoute(route, seq) {
  const taxonId = route.taxonId;
  refreshPhotoStatus();

  if (!taxonIndex.size && !appBooted) {
    speciesElements.detail.innerHTML = '<p class="muted">Loading taxon profile…</p>';
    await bootData().catch(() => {});
    if (seq !== routeRenderSeq) return;
  }

  const entry = taxonIndex.get(taxonId);
  if (!entry) {
    currentSpeciesId = null;
    if (speciesElements.rankBadge) speciesElements.rankBadge.textContent = 'Taxon';
    speciesElements.detail.innerHTML = `
      <h3>Taxon not found</h3>
      <p class="muted">No bundled taxon matches <code>${escapeHtml(taxonId)}</code>.</p>
      <p><a href="#/">Return home</a> or search above.</p>
    `;
    return;
  }

  currentSpeciesId = taxonId;
  if (speciesElements.rankBadge) {
    speciesElements.rankBadge.textContent = formatRankBadge(entry.rank);
  }
  const detail = speciesElements.detail;

  const keyLinks = (entry.keys || [])
    .map(keyId => {
      const href = formatRoute({ view: 'key', keyId: String(keyId) });
      return `<li><a class="link" href="${escapeHtml(href)}">${escapeHtml(formatAppearsInKeyLabel(keyId))}</a></li>`;
    })
    .join('');

  const ownKey = entry.toKey
    ? `<p><a class="btn-link btn-secondary" href="${escapeHtml(formatRoute({ view: 'key', keyId: String(entry.toKey) }))}">Open key to ${escapeHtml(getKeyTitle(entry.toKey))} →</a></p>`
    : '';
  const appearsInHeading = (entry.keys || []).length === 1 ? 'Appears in key' : 'Appears in keys';
  const appearsIn = keyLinks
    ? `<h4>${appearsInHeading}</h4><ul class="key-links">${keyLinks}</ul>`
    : '';
  const genusSpecies = buildGenusSpeciesHtml(entry);

  detail.innerHTML = `
    <h3 class="scientific_name">${escapeHtml(entry.name)}</h3>
    <div class="taxon-description">
      ${entry.vernacular ? `<p class="vernacular">${escapeHtml(entry.vernacular)}</p>` : ''}
      <p class="muted">Loading description…</p>
    </div>
    ${ownKey}
    ${appearsIn}
    <p><a href="${escapeHtml(taxonUrlFromId(taxonId))}" target="_blank" rel="noopener">Open VicFlora entry</a></p>
    ${genusSpecies}
  `;
  fillDescription(detail.querySelector('.taxon-description'), taxonId, { showClassification: true });
  window.scrollTo({ top: 0, behavior: 'auto' });
}

// ---------------------------------------------------------------------------
// Glossary popover
// ---------------------------------------------------------------------------

function annotateGlossary(root) {
  glossary?.annotate(root);
}

const RELATIONSHIP_LABELS = {
  'isOpposedTo': 'Opposite',
  'isRelatedTo(cf.)': 'Compare',
  'hasExactSynonym': 'Synonym',
  'hasPartiallyOverlappingSynonym': 'Similar',
  'hasApproximatelyEqualSynonym': 'Similar',
  'hasVariation': 'Variant',
  'isVariationOf': 'Variant of',
  'hasPlural': 'Plural',
  'isPluralOf': 'Singular',
  'hasAbbreviation': 'Abbreviation',
  'isAbbreviationOf': 'Abbreviation of',
  'hasAdjective': 'Adjective',
  'isAdjectiveOf': 'Noun'
};

function linkifyGlossaryDefinition(container, { mode = 'route' } = {}) {
  if (!container || !glossary) return;
  container.querySelectorAll('a.glossary-link').forEach(link => {
    const text = link.textContent.trim();
    const target = glossary.lookup(text);
    if (!target) {
      link.replaceWith(document.createTextNode(text));
      return;
    }
    if (mode === 'popover') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'link';
      btn.dataset.gloss = target.name;
      btn.textContent = text;
      link.replaceWith(btn);
    } else {
      link.className = 'link';
      link.href = formatRoute({ view: 'glossary', term: target.name });
    }
  });
}

async function renderGlossaryRoute(route, seq) {
  if (!glossaryElements.detail) return;
  const requested = route.term || '';

  if (!glossary && !appBooted) {
    glossaryElements.detail.innerHTML = '<p class="muted">Loading glossary…</p>';
    await bootData().catch(() => {});
    if (seq !== routeRenderSeq) return;
  }

  const term = glossary?.lookup(requested);
  if (!term) {
    glossaryElements.detail.innerHTML = `
      <h2>Glossary term not found</h2>
      <p class="muted">No glossary entry matches <code>${escapeHtml(requested)}</code>.</p>
      <p><a href="#/">Return home</a> or search above.</p>
    `;
    return;
  }

  const relatedItems = (term.related || [])
    .filter(([, name]) => name !== term.definedBy)
    .map(([type, name]) => {
      const label = RELATIONSHIP_LABELS[type] || 'See';
      const target = glossary.lookup(name);
      const link = target
        ? `<a class="link" href="${escapeHtml(formatRoute({ view: 'glossary', term: target.name }))}">${escapeHtml(name)}</a>`
        : escapeHtml(name);
      return `<li><span>${label}:</span> ${link}</li>`;
    })
    .join('');

  const variantNote = term.definedBy
    ? `<p class="muted">Variant of <a class="link" href="${escapeHtml(formatRoute({ view: 'glossary', term: term.definedBy }))}"><strong>${escapeHtml(term.definedBy)}</strong></a></p>`
    : '';

  glossaryElements.detail.innerHTML = `
    <h2>${escapeHtml(term.name)}</h2>
    ${variantNote}
    <div class="gloss-definition">${term.definition || '<p class="muted">No definition available.</p>'}</div>
    ${relatedItems ? `<h3>Related terms</h3><ul class="gloss-related">${relatedItems}</ul>` : ''}
  `;
  linkifyGlossaryDefinition(glossaryElements.detail.querySelector('.gloss-definition'), {
    mode: 'route'
  });
  window.scrollTo({ top: 0, behavior: 'auto' });
}

let activeGlossaryTrigger = null;

function setActiveGlossaryTrigger(triggerEl) {
  if (activeGlossaryTrigger && activeGlossaryTrigger !== triggerEl) {
    activeGlossaryTrigger.classList.remove('is-active');
  }
  activeGlossaryTrigger = triggerEl && !glossaryPopover.contains(triggerEl) ? triggerEl : null;
  if (activeGlossaryTrigger) {
    activeGlossaryTrigger.classList.add('is-active');
  }
}

function showGlossaryTerm(word, triggerEl = null) {
  const term = glossary?.lookup(word);
  if (!term) return;
  const related = term.related
    .filter(([, name]) => name !== term.definedBy)
    .map(([type, name]) => {
      const label = RELATIONSHIP_LABELS[type] || 'See';
      const link = glossary.lookup(name)
        ? `<button type="button" class="link" data-gloss="${escapeHtml(name)}">${escapeHtml(name)}</button>`
        : escapeHtml(name);
      return `<li><span>${label}:</span> ${link}</li>`;
    })
    .join('');
  glossaryPopover.innerHTML = `
    <button type="button" class="gloss-close" aria-label="Close">×</button>
    <h3>${escapeHtml(term.name)}</h3>
    ${term.definedBy ? `<p class="muted">Variant of <strong>${escapeHtml(term.definedBy)}</strong></p>` : ''}
    <div class="gloss-definition">${term.definition || '<p class="muted">No definition.</p>'}</div>
    ${related ? `<ul class="gloss-related">${related}</ul>` : ''}
  `;
  linkifyGlossaryDefinition(glossaryPopover.querySelector('.gloss-definition'), {
    mode: 'popover'
  });
  setActiveGlossaryTrigger(triggerEl);
  glossaryPopover.scrollTop = 0;
  glossaryPopover.hidden = false;
}

function hideGlossaryTerm() {
  setActiveGlossaryTrigger(null);
  glossaryPopover.hidden = true;
}

// Capture phase so tapping a term inside a lead button shows the definition
// instead of choosing the lead.
function initGlossary() {
  document.addEventListener(
    'click',
    event => {
      const target = event.target instanceof Element ? event.target : event.target?.parentElement;
      const term = target?.closest('[data-gloss]');
      if (term) {
        event.preventDefault();
        event.stopPropagation();
        showGlossaryTerm(term.dataset.gloss, term);
        return;
      }
      if (!glossaryPopover.hidden && (!target || !glossaryPopover.contains(target) || target.closest('.gloss-close'))) {
        hideGlossaryTerm();
      }
    },
    true
  );
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      hideGlossaryTerm();
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      const target = event.target instanceof Element ? event.target : event.target?.parentElement;
      const term = target?.closest('.gloss[data-gloss]');
      if (term) {
        event.preventDefault();
        showGlossaryTerm(term.dataset.gloss, term);
      }
    }
  });
}

function initSpeciesLinks() {
  document.addEventListener('click', event => {
    const taxonLink = event.target.closest('[data-taxon]');
    if (!taxonLink) return;
    const id = taxonLink.dataset.taxon;
    if (id && taxonIndex.has(id)) {
      event.preventDefault();
      navigateTo({ view: 'taxon', taxonId: id });
    } else if (taxonLink.dataset.fallbackUrl) {
      event.preventDefault();
      window.open(taxonLink.dataset.fallbackUrl, '_blank', 'noopener,noreferrer');
    }
  });
}

// ---------------------------------------------------------------------------
// Offline photo storage & manual update check
// ---------------------------------------------------------------------------

function setPhotosControls(html) {
  photoControlsHtml = html || '';
  renderOfflineControls();
}

function renderPhotosStatus() {
  if (!photosStatusEl) return;
  if (photoSyncClearing) {
    photosStatusEl.textContent = 'Removing offline species photos & drawings…';
    setPhotosControls('<button type="button" class="secondary" disabled>Removing…</button>');
    return;
  }
  if (photoStore.isDisabled()) {
    photosStatusEl.textContent =
      'Offline species photos & drawings are off (0 MB stored). Photos still load online when you have a connection.';
    setPhotosControls(
      photoStatus?.supported === false
        ? ''
        : '<button type="button" class="secondary" data-photo-enable-sync="true">Download offline images</button>'
    );
    return;
  }
  if (photoSyncProgress && photoSyncProgress.phase !== 'done') {
    const { loadedBytes, totalBytes } = photoSyncProgress;
    photosStatusEl.textContent = `Syncing offline species photos & drawings (${formatBytes(loadedBytes)} / ${formatBytes(totalBytes)})…`;
    setPhotosControls(
      '<button type="button" class="danger-subtle" data-photo-drop="true">Stop &amp; drop offline images</button>'
    );
    return;
  }
  if (photoSyncQuotaExceeded) {
    photosStatusEl.textContent = 'Offline species photos paused: not enough free storage on this device.';
    setPhotosControls(
      '<button type="button" class="danger-subtle" data-photo-drop="true">Drop offline images &amp; don’t resync them</button>'
    );
    return;
  }
  if (photoStatus?.supported !== false && !photoStatus?.synced && isWaitingForCoreOffline()) {
    photosStatusEl.textContent = 'Waiting for offline keys to finish before syncing photos…';
    setPhotosControls(
      '<button type="button" class="secondary" disabled>Sync now</button>' +
        '<button type="button" class="danger-subtle" data-photo-drop="true">Drop offline images &amp; don’t resync them</button>'
    );
    return;
  }
  if (!photoStatus?.available) {
    if (photoSyncSkippedReason === 'constrained-network' || photoStatus?.constrainedNetwork) {
      photosStatusEl.textContent = 'Offline species photos paused on low-data connection.';
      setPhotosControls(
        '<button type="button" class="secondary" data-photo-force-sync="true">Sync now</button>' +
          '<button type="button" class="danger-subtle" data-photo-drop="true">Don’t store offline images</button>'
      );
      return;
    }
    photosStatusEl.textContent = photoStatus?.supported === false
      ? 'Species photos load online when connected.'
      : 'Offline species photos & drawings have not synced yet.';
    setPhotosControls(
      photoStatus?.supported === false
        ? ''
        : '<button type="button" class="danger-subtle" data-photo-drop="true">Drop offline images &amp; don’t resync them</button>'
    );
    return;
  }
  const sizeLabel = formatBytes(photoStatus.totalBytes);
  const countLabel = photoStatus.taxaCount.toLocaleString();
  const drawingDetail = photoStatus.drawingsCount
    ? `, ${photoStatus.drawingsCount.toLocaleString()} with drawings`
    : '';
  const mediaLabel = photoStatus.drawingsCount ? 'photos & drawings' : 'photos';
  if (photoStatus.synced) {
    photosStatusEl.textContent = `Offline species ${mediaLabel} ready: ${countLabel} taxa (${sizeLabel}${drawingDetail}) stored separately from app updates.`;
    setPhotosControls(
      '<button type="button" class="danger-subtle" data-photo-drop="true">Drop offline images &amp; don’t resync them</button>'
    );
  } else if (!photoStatus.supported) {
    photosStatusEl.textContent = `Species ${mediaLabel} (${countLabel} taxa) load online when connected.`;
    setPhotosControls('');
  } else if (photoSyncSkippedReason === 'constrained-network' || photoStatus.constrainedNetwork) {
    photosStatusEl.textContent = `Offline species ${mediaLabel} paused on low-data connection (${photoStatus.matchedShardCount}/${photoStatus.shardCount} packs synced, ${sizeLabel} total).`;
    setPhotosControls(
      '<button type="button" class="secondary" data-photo-force-sync="true">Sync now</button>' +
        '<button type="button" class="danger-subtle" data-photo-drop="true">Drop offline images &amp; don’t resync them</button>'
    );
  } else {
    const retryNote = photoSyncLastError ? ' Will resume automatically when signal improves.' : '';
    photosStatusEl.textContent = `Offline species ${mediaLabel}: ${photoStatus.matchedShardCount}/${photoStatus.shardCount} packs synced (${sizeLabel} total).${retryNote}`;
    setPhotosControls(
      '<button type="button" class="secondary" data-photo-force-sync="true">Sync now</button>' +
        '<button type="button" class="danger-subtle" data-photo-drop="true">Drop offline images &amp; don’t resync them</button>'
    );
  }
}

async function refreshPhotoStatus() {
  try {
    photoStatus = await photoStore.getStatus();
  } catch (error) {
    console.warn('Could not inspect photo status:', error);
  }
  renderPhotosStatus();
}

function refreshVisiblePhotos(shardIndex = null, { force = false } = {}) {
  const containers = [
    currentRoute.view === 'taxon' ? speciesElements.detail.querySelector('.taxon-description') : null,
    currentRoute.view === 'key' && dichElements.result.classList.contains('visible')
      ? dichElements.result.querySelector('.taxon-description')
      : null
  ].filter(Boolean);

  for (const container of containers) {
    const token = container.dataset.renderToken;
    if (!token || !container.dataset.photoPrimaryId) continue;
    if (!force) {
      if (container.dataset.photoState === 'none' || container.dataset.photoState === 'offline') continue;
      const figs = Array.from(container.querySelectorAll('.taxon-photo'));
      if (figs.length && figs.every(fig => fig.dataset.photoOffline === 'true')) continue;
      if (shardIndex != null && figs.length) {
        const targetShard = String(shardIndex);
        const hasMatchingShard = figs.some(
          fig => fig.dataset.photoOffline !== 'true' && fig.dataset.photoShard === targetShard
        );
        if (!hasMatchingShard) continue;
      }
    }
    attachTaxonPhoto(container, token);
  }
}

function updatePhotoProgressStatus(text) {
  // Never stomp on key errors, incomplete core caching, or user action messages.
  const current = statusEl?.textContent || '';
  if (
    !(statusOwnedByOffline && offlineManager.getState().status === 'ready') &&
    !current.startsWith('Caching offline photos')
  ) {
    return;
  }
  setStatus(text);
}

async function syncPhotosInBackground({ force = false, immediate = false } = {}) {
  if (photoStore.isDisabled()) return { status: 'disabled' };
  if (photoSyncClearing) return { status: 'busy' };
  if (isWaitingForCoreOffline()) {
    renderPhotosStatus();
    return { status: 'waiting-core' };
  }
  if (activePhotoSyncPromise) return activePhotoSyncPromise;
  const now = Date.now();
  if (!force && !immediate && now - lastAutoSyncAttemptAt < 5000) {
    return { status: 'throttled' };
  }
  lastAutoSyncAttemptAt = now;

  const controller = new AbortController();
  activePhotoSyncController = controller;
  const run = (async () => {
    try {
      if (controller.signal.aborted || photoStore.isDisabled()) {
        return { status: 'aborted' };
      }

      photoSyncLastError = null;
      photoSyncSkippedReason = null;

      const result = await photoStore.syncPack({
        force,
        signal: controller.signal,
        onProgress: progress => {
          photoSyncProgress = progress;
          const ts = Date.now();
          if (progress.phase === 'done' || ts - lastStatusUpdateAt >= 500) {
            lastStatusUpdateAt = ts;
            renderPhotosStatus();
            if (updateCheckState.phase === 'checking-photos') {
              renderOfflineCoreStatus();
            }
            if (progress.phase !== 'done') {
              updatePhotoProgressStatus(
                `Caching offline photos (${formatBytes(progress.loadedBytes)} / ${formatBytes(progress.totalBytes)})…`
              );
            }
          }
        },
        onShardComplete: ({ shardIndex }) => {
          refreshVisiblePhotos(shardIndex);
        }
      });

      photoSyncProgress = null;
      photoSyncQuotaExceeded = Boolean(result.quotaExceeded);
      photoSyncSkippedReason = result.skippedReason || null;
      if (result.upToDate || result.synced) {
        lastPhotoCheckAt = Date.now();
      }
      await refreshPhotoStatus();
      if (result.synced) {
        refreshVisiblePhotos();
      }
      if (statusEl?.textContent.startsWith('Caching offline photos')) {
        setOfflineStatus();
      }
      if (result.quotaExceeded) return { status: 'quota' };
      if (result.synced) return { status: 'updated', downloadedBytes: result.downloadedBytes };
      if (result.upToDate) return { status: 'up-to-date' };
      if (result.skippedReason) return { status: 'skipped', reason: result.skippedReason };
      return { status: 'up-to-date' };
    } catch (error) {
      photoSyncProgress = null;
      const aborted = error?.name === 'AbortError' || photoStore.isDisabled();
      if (!aborted) {
        photoSyncLastError = error.message || 'Network interrupted';
        console.warn('Background photo sync paused:', error);
      }
      await refreshPhotoStatus();
      if (statusEl?.textContent.startsWith('Caching offline photos')) {
        setOfflineStatus();
      }
      return aborted
        ? { status: 'aborted' }
        : { status: 'error', error: error.message || 'Network interrupted' };
    } finally {
      if (activePhotoSyncController === controller) {
        activePhotoSyncController = null;
      }
      if (activePhotoSyncPromise === run) {
        activePhotoSyncPromise = null;
      }
    }
  })();
  activePhotoSyncPromise = run;
  return run;
}

async function checkForUpdates() {
  if (activeUpdateCheckPromise) return activeUpdateCheckPromise;

  const run = (async () => {
    if (navigator.onLine === false) {
      updateCheckState = {
        phase: 'done',
        message: 'You’re offline — connect to the internet to check for updates.'
      };
      renderOfflineCoreStatus();
      return;
    }

    updateCheckState = { phase: 'checking', message: null };
    renderOfflineCoreStatus();

    const swResult = await offlineManager.checkForUpdate();

    if (swResult.status === 'updated') {
      updateCheckState = {
        phase: 'done',
        message: 'Update downloaded — reloading…'
      };
      renderOfflineCoreStatus();
      return;
    }

    if (swResult.status === 'offline') {
      updateCheckState = {
        phase: 'done',
        message: 'You’re offline — connect to the internet to check for updates.'
      };
      renderOfflineCoreStatus();
      return;
    }

    if (swResult.status === 'unsupported') {
      updateCheckState = { phase: 'idle', message: null };
      renderOfflineCoreStatus();
      return;
    }

    if (swResult.status === 'error') {
      updateCheckState = {
        phase: 'done',
        message: 'Could not check for app updates — check your connection and try again.'
      };
      renderOfflineCoreStatus();
      return;
    }

    if (photoStore.isDisabled() || photoStatus?.supported === false) {
      updateCheckState = {
        phase: 'done',
        message: 'App & keys are up to date.'
      };
      renderOfflineCoreStatus();
      return;
    }

    updateCheckState = { phase: 'checking-photos', message: null };
    renderOfflineCoreStatus();

    const photoResult = await syncPhotosInBackground({ force: true, immediate: true });

    if (photoResult?.status === 'updated') {
      updateCheckState = {
        phase: 'done',
        message: 'Updated offline photos — everything is up to date.'
      };
    } else if (photoResult?.status === 'up-to-date') {
      updateCheckState = {
        phase: 'done',
        message: 'Everything is up to date (keys & photos).'
      };
    } else if (photoResult?.status === 'quota') {
      updateCheckState = {
        phase: 'done',
        message: 'App & keys are up to date, but photos could not update (not enough storage).'
      };
    } else if (
      photoResult?.status === 'disabled' ||
      photoResult?.status === 'aborted' ||
      (photoResult?.status === 'skipped' && photoResult.reason === 'unsupported')
    ) {
      updateCheckState = {
        phase: 'done',
        message: 'App & keys are up to date.'
      };
    } else if (photoResult?.status === 'skipped' && photoResult.reason === 'locked') {
      updateCheckState = {
        phase: 'done',
        message: 'App & keys are up to date. Photos are syncing in another tab.'
      };
    } else if (photoResult?.status === 'skipped' && photoResult.reason === 'offline') {
      updateCheckState = {
        phase: 'done',
        message: 'App & keys are up to date, but you went offline before photos could be checked.'
      };
    } else {
      updateCheckState = {
        phase: 'done',
        message: 'App & keys are up to date, but could not check photos — try again later.'
      };
    }
    renderOfflineCoreStatus();
  })();

  activeUpdateCheckPromise = run;
  try {
    return await run;
  } finally {
    if (activeUpdateCheckPromise === run) {
      activeUpdateCheckPromise = null;
    }
  }
}

async function dropOfflinePhotos() {
  if (photoSyncClearing) return;
  photoStore.setDisabled(true);
  photoSyncClearing = true;
  photoSyncQuotaExceeded = false;
  photoSyncLastError = null;
  photoSyncSkippedReason = 'disabled';
  renderPhotosStatus();

  try {
    activePhotoSyncController?.abort();
    if (activePhotoSyncPromise) {
      await activePhotoSyncPromise.catch(() => {});
    }
    await photoStore.clearPack();
  } catch (error) {
    console.warn('Failed to clear offline photo storage:', error);
  } finally {
    photoSyncProgress = null;
    photoSyncClearing = false;
    if (statusEl?.textContent.startsWith('Caching offline photos')) {
      setOfflineStatus();
    }
    await refreshPhotoStatus();
    refreshVisiblePhotos(null, { force: true });
  }
}

async function enableAndSyncOfflinePhotos() {
  if (photoSyncClearing) return;
  photoStore.setDisabled(false);
  photoSyncSkippedReason = null;
  photoSyncQuotaExceeded = false;
  photoSyncLastError = null;
  await refreshPhotoStatus();
  syncPhotosInBackground({ force: true, immediate: true });
}

const PHOTO_UPDATE_RECHECK_MS = 6 * 60 * 60 * 1000;

function shouldCheckPhotosOnResume() {
  if (!appBooted || photoStore.isDisabled()) return false;
  if (!photoStatus?.synced) return true;
  return Date.now() - lastPhotoCheckAt >= PHOTO_UPDATE_RECHECK_MS;
}

function initPhotos() {
  window.addEventListener('online', () => {
    if (appBooted && !photoStore.isDisabled()) syncPhotosInBackground({ immediate: true });
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && shouldCheckPhotosOnResume()) {
      syncPhotosInBackground();
    }
  });
  window.addEventListener('pageshow', () => {
    if (shouldCheckPhotosOnResume()) {
      syncPhotosInBackground();
    }
  });
  document.addEventListener('click', event => {
    if (event.target.closest('[data-offline-retry]')) {
      offlineManager.retryNow();
      retryMissingViewData({ retryIfInFlight: true });
      return;
    }
    if (event.target.closest('[data-check-updates]')) {
      checkForUpdates();
      return;
    }
    if (event.target.closest('[data-photo-drop]')) {
      dropOfflinePhotos();
      return;
    }
    if (event.target.closest('[data-photo-enable-sync]')) {
      enableAndSyncOfflinePhotos();
      return;
    }
    if (event.target.closest('[data-photo-force-sync]')) {
      syncPhotosInBackground({ force: true });
      return;
    }
    const loadBtn = event.target.closest('[data-load-remote-photo]');
    if (loadBtn) {
      const container = loadBtn.closest('.taxon-description');
      if (container?.dataset.renderToken) {
        attachTaxonPhoto(container, container.dataset.renderToken, { allowRemote: true, forceRemote: true });
      }
    }
  });
  initPhotoLightbox();
  refreshPhotoStatus();
}

// ---------------------------------------------------------------------------
// Set my location view & header indicator
// ---------------------------------------------------------------------------

let locationBioregionData = null;
let locationControlsBound = false;
let locationGpsBusy = false;
let pendingLocationRadiusKm = normalizeRadiusKm(locationTracker.getLocation()?.radiusKm || 0);

function getActiveBioregionContext() {
  const loc = locationTracker.getLocation();
  const codes = getLocationBioregionCodes(loc);
  if (!codes.length || !Array.isArray(taxonIndex?.bioregionCodes)) return null;
  let mask = 0;
  const validCodes = [];
  for (const code of codes) {
    const idx = taxonIndex.bioregionCodes.indexOf(code);
    if (idx >= 0) {
      mask |= 1 << idx;
      validCodes.push(code);
    }
  }
  if (!mask) return null;
  return {
    code: loc.bioregionCode,
    codes: validCodes,
    names: getLocationBioregionNames(loc),
    name: formatLocationAreaLabel(loc),
    radiusKm: normalizeRadiusKm(loc.radiusKm),
    bit: mask,
    filterKey: validCodes.slice().sort().join(',')
  };
}

function isTaxonAllowedInBioregion(taxonId, ctx) {
  if (!ctx || !taxonId) return true;
  const entry = taxonIndex.get(taxonId);
  if (!entry || !entry.br) return true;
  return (entry.br & ctx.bit) !== 0;
}

function syncMultiSessionLocationFilter(session) {
  if (!session) return;
  const ctx = getActiveBioregionContext();
  if (!ctx) {
    session.setAllowedEntities(null);
    return;
  }
  session.setAllowedEntities(entity => isTaxonAllowedInBioregion(entity.taxonId, ctx));
}

function syncDichNavigatorLocationFilter(nav) {
  if (!nav) return;
  const ctx = getActiveBioregionContext();
  if (!ctx) {
    nav.setTaxonFilter(null, null);
    return;
  }
  nav.setTaxonFilter(taxonId => isTaxonAllowedInBioregion(taxonId, ctx), ctx.filterKey);
}

function setLocationFeedback(message, { isError = false } = {}) {
  const el = locationElements.feedback;
  if (!el) return;
  if (!message) {
    el.textContent = '';
    el.hidden = true;
    el.classList.remove('is-error');
    return;
  }
  el.textContent = message;
  el.hidden = false;
  el.classList.toggle('is-error', isError);
}

function updateLocationBanner(loc, activeView = currentRoute.view) {
  const banner = locationElements.banner;
  const nameEl = locationElements.bannerName;
  if (!banner || !nameEl) return;
  const visible = Boolean(loc && activeView !== 'location');
  if (visible) {
    nameEl.textContent = formatLocationAreaLabel(loc);
    banner.hidden = false;
  } else {
    banner.hidden = true;
    nameEl.textContent = '';
  }
}

function updateLocationHeader(loc) {
  const link = locationElements.headerLink;
  const label = locationElements.headerLabel;
  if (!link || !label) return;
  if (loc) {
    const shortLabel = formatLocationShortLabel(loc);
    const fullLabel = formatLocationAreaLabel(loc);
    label.textContent = shortLabel;
    link.classList.add('is-set');
    const sourceLabel = loc.source === 'gps' ? 'device GPS' : 'map selection';
    link.title = `Your location: ${fullLabel} (via ${sourceLabel}) — click to change`;
    link.setAttribute('aria-label', `Location: ${fullLabel}. Change location`);
  } else {
    label.textContent = 'Set location';
    link.classList.remove('is-set');
    link.title = 'Set your location in Victoria';
    link.setAttribute('aria-label', 'Set my location');
  }
}

function renderLocationRadiusControl(radiusKm) {
  const km = normalizeRadiusKm(radiusKm);
  if (locationElements.radiusSlider) {
    locationElements.radiusSlider.value = String(km);
  }
}

function renderLocationStatus(loc) {
  const codes = getLocationBioregionCodes(loc);
  const names = getLocationBioregionNames(loc);
  const radiusKm = loc ? normalizeRadiusKm(loc.radiusKm) : pendingLocationRadiusKm;

  if (locationElements.summary) {
    if (loc) {
      if (codes.length > 1) {
        locationElements.summary.innerHTML =
          `Location set to <strong>${escapeHtml(loc.bioregionName)}</strong> <span class="location-code">(+${codes.length - 1} ${codes.length - 1 === 1 ? 'bioregion' : 'bioregions'})</span>`;
      } else {
        locationElements.summary.innerHTML =
          `Location set to <strong>${escapeHtml(loc.bioregionName)}</strong> <span class="location-code">(${escapeHtml(loc.bioregionCode)})</span>`;
      }
    } else {
      locationElements.summary.textContent = 'No location set.';
    }
  }

  if (locationElements.coveredRegions) {
    if (loc && names.length > 1) {
      locationElements.coveredRegions.textContent = `Bioregions: ${names.join(', ')}`;
      locationElements.coveredRegions.hidden = false;
    } else {
      locationElements.coveredRegions.textContent = '';
      locationElements.coveredRegions.hidden = true;
    }
  }

  renderLocationRadiusControl(radiusKm);

  if (locationElements.clearBtn) {
    locationElements.clearBtn.hidden = !loc;
  }

  if (locationElements.gpsBtn) {
    if (!locationTracker.isSupported()) {
      locationElements.gpsBtn.disabled = true;
      locationElements.gpsBtn.textContent = 'GPS unavailable in this browser';
    } else if (locationGpsBusy) {
      locationElements.gpsBtn.disabled = true;
      locationElements.gpsBtn.textContent = 'Locating…';
    } else {
      locationElements.gpsBtn.disabled = false;
      locationElements.gpsBtn.textContent =
        loc?.source === 'gps' ? 'Update via device GPS' : 'Use my device GPS';
    }
  }

  if (locationElements.regionSelect && !locationElements.regionSelect.disabled) {
    locationElements.regionSelect.value = loc && codes.length === 1 ? loc.bioregionCode : '';
  }
}

function populateLocationRegionSelect(bioregionData) {
  const select = locationElements.regionSelect;
  if (!select || !bioregionData?.regions?.length) return;
  const currentLoc = locationTracker.getLocation();
  const currentCodes = getLocationBioregionCodes(currentLoc);
  const selectedVal = currentLoc && currentCodes.length === 1 ? currentLoc.bioregionCode : '';
  if (select.dataset.populated === 'true') {
    select.disabled = false;
    select.value = selectedVal;
    return;
  }
  const sorted = [...bioregionData.regions].sort((a, b) => a.name.localeCompare(b.name));
  select.innerHTML = '';
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = 'Choose a bioregion…';
  select.append(placeholder);
  for (const region of sorted) {
    const opt = document.createElement('option');
    opt.value = region.code;
    opt.textContent = `${region.name} (${region.code})`;
    select.append(opt);
  }
  select.dataset.populated = 'true';
  select.disabled = false;
  select.value = selectedVal;
}

async function renderLocationRoute(seq) {
  setLocationFeedback('');
  renderLocationStatus(locationTracker.getLocation());

  if (!locationBioregionData && locationElements.mapHost && !locationElements.mapHost.querySelector('.location-picker-card')) {
    locationElements.mapHost.innerHTML = '<p class="muted">Loading Victoria bioregion map…</p>';
  }

  const data = await ensureBioregionsLoaded(() => dataStore.readResponse('bioregions'));
  if (seq !== routeRenderSeq) return;

  if (!data?.regions?.length || !data?.projection) {
    if (locationElements.mapHost) {
      const msg =
        navigator.onLine === false
          ? 'Offline — bioregion map data has not finished downloading yet. Reconnect to load.'
          : 'Could not load Victoria bioregion map data.';
      locationElements.mapHost.innerHTML =
        `<p>${escapeHtml(msg)} <button type="button" class="secondary" data-offline-retry="true">Retry</button></p>`;
    }
    return;
  }

  locationBioregionData = data;
  populateLocationRegionSelect(data);

  if (locationElements.mapHost && !locationElements.mapHost.querySelector('.location-picker-card')) {
    const picker = createLocationPickerMap(data, {
      tracker: locationTracker,
      getRadiusKm: () => pendingLocationRadiusKm,
      onSelect: () => {
        setLocationFeedback('');
      },
      onOutsideClick: () => {
        setLocationFeedback('Tap inside Victoria to pick a bioregion.', { isError: true });
      }
    });
    if (picker) {
      locationElements.mapHost.replaceChildren(picker);
    }
  }
  renderLocationStatus(locationTracker.getLocation());
}

function applyLocationRadiusChange(nextKm) {
  pendingLocationRadiusKm = normalizeRadiusKm(nextKm);
  const currentLoc = locationTracker.getLocation();
  if (currentLoc && locationBioregionData) {
    const result = locationTracker.setRadiusKm(pendingLocationRadiusKm, locationBioregionData);
    if (result.ok) {
      setLocationFeedback('');
      return;
    }
  }
  renderLocationRadiusControl(pendingLocationRadiusKm);
  if (!currentLoc && pendingLocationRadiusKm > 0) {
    setLocationFeedback('Tap the map to place your area.');
  } else {
    setLocationFeedback('');
  }
}

function initLocation() {
  if (locationControlsBound) return;
  locationControlsBound = true;

  const initial = locationTracker.getLocation();
  pendingLocationRadiusKm = normalizeRadiusKm(initial?.radiusKm || 0);
  updateLocationHeader(initial);
  updateLocationBanner(initial);
  renderLocationStatus(initial);

  locationTracker.subscribe(loc => {
    pendingLocationRadiusKm = loc ? normalizeRadiusKm(loc.radiusKm) : 0;
    searchIgnoreLocationFilter = false;
    updateLocationHeader(loc);
    updateLocationBanner(loc);
    renderLocationStatus(loc);
    renderHomeQuickStart();
    renderUnifiedSearch();
    refreshActiveGenusSpecies();

    for (const cached of multiSessions.values()) {
      syncMultiSessionLocationFilter(cached.session);
    }
    if (currentRoute.view === 'multi' && multiSession) {
      renderMultiAll(multiSession);
    }
    if (dichNavigator) {
      syncDichNavigatorLocationFilter(dichNavigator);
      if (currentRoute.view === 'key') {
        renderDichotomousRoute(currentRoute, ++routeRenderSeq);
      }
    }
  });

  locationElements.radiusSlider?.addEventListener('input', event => {
    applyLocationRadiusChange(event.target.value);
  });

  document.addEventListener('click', event => {
    if (event.target.closest('[data-clear-location]')) {
      locationGpsBusy = false;
      locationTracker.clearLocation();
    }
  });

  locationElements.gpsBtn?.addEventListener('click', async () => {
    if (locationGpsBusy) return;
    locationGpsBusy = true;
    setLocationFeedback('Requesting GPS location from your device…');
    renderLocationStatus(locationTracker.getLocation());

    let data = locationBioregionData;
    if (!data) {
      data = await ensureBioregionsLoaded(() => dataStore.readResponse('bioregions'));
      if (data?.regions?.length) {
        locationBioregionData = data;
        populateLocationRegionSelect(data);
      }
    }

    const result = await locationTracker.requestGpsLocation(data, {
      radiusKm: pendingLocationRadiusKm
    });
    locationGpsBusy = false;
    renderLocationStatus(locationTracker.getLocation());

    if (result.ok) {
      setLocationFeedback('');
    } else if (result.reason === 'superseded') {
      return;
    } else if (result.reason === 'denied') {
      setLocationFeedback(
        'Location permission was denied. You can still tap the map or choose a bioregion below.',
        { isError: true }
      );
    } else if (result.reason === 'outside-victoria') {
      setLocationFeedback(
        'Your GPS position appears to be outside Victoria. Tap the map or choose a bioregion instead.',
        { isError: true }
      );
    } else if (result.reason === 'timeout') {
      setLocationFeedback('GPS timed out. Try again or tap the map below.', { isError: true });
    } else if (result.reason === 'unavailable') {
      setLocationFeedback(
        'Could not determine your device location. Tap the map or choose a bioregion below.',
        { isError: true }
      );
    } else if (result.reason === 'no-map-data') {
      setLocationFeedback(
        'Bioregion map data is still loading. Try again once offline data is ready.',
        { isError: true }
      );
    } else {
      setLocationFeedback('Could not read device location. Tap the map below instead.', { isError: true });
    }
  });

  locationElements.clearBtn?.addEventListener('click', () => {
    locationGpsBusy = false;
    locationTracker.clearLocation();
    setLocationFeedback('Saved location cleared.');
  });

  locationElements.regionSelect?.addEventListener('change', event => {
    const code = event.target.value;
    if (!code || !locationBioregionData) return;
    locationGpsBusy = false;
    const result = locationTracker.setManualRegion(code, locationBioregionData);
    if (result.ok) {
      setLocationFeedback('');
    }
  });
}

// ---------------------------------------------------------------------------
// Boot & offline recovery
// ---------------------------------------------------------------------------

const bootLoader = createRetryableLoader(async () => {
  await loadCoreData();
  appBooted = true;
  setOfflineStatus();
  syncPhotosInBackground({ immediate: true });
});

function bootData({ retryIfInFlight = false } = {}) {
  return bootLoader.run({ retryIfInFlight }).catch(error => {
    console.error(error);
    const offlineMsg =
      navigator.onLine === false
        ? 'Offline — keys have not finished downloading yet. Reconnect to load automatically.'
        : `Could not load search index (${error.message}).`;
    setStatus(offlineMsg);
    if (homeElements.multiList && !multiKeyMetaList.length) {
      homeElements.multiList.innerHTML =
        `<p>${escapeHtml(offlineMsg)} <button type="button" class="secondary" data-offline-retry="true">Retry</button></p>`;
    }
  });
}

function retryMissingViewData({ retryIfInFlight = false } = {}) {
  if (!appBooted) {
    bootData({ retryIfInFlight });
  }
  if (currentRoute.view === 'key' && !dichLoader.isCompleted()) {
    renderRoute(currentRoute);
  }
  if (currentRoute.view === 'multi' && !multiLoader.isCompleted()) {
    renderRoute(currentRoute);
  }
  if (currentRoute.view === 'taxon' && currentSpeciesId && !descriptionsLoader.isCompleted()) {
    renderRoute(currentRoute);
  }
  if (currentRoute.view === 'location' && !locationBioregionData) {
    renderRoute(currentRoute);
  }
}

function init() {
  initHistoryNav();
  initUnifiedSearch();
  initInstallPrompt();
  initLocation();
  initSpeciesLinks();
  initPhotos();
  initGlossary();
  offlineManager.start();
  renderOfflineCoreStatus();

  window.addEventListener('hashchange', () => applyHashChange({ recordHistory: true }));
  window.addEventListener('online', () => {
    retryMissingViewData({ retryIfInFlight: true });
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && navigator.onLine !== false) {
      retryMissingViewData({ retryIfInFlight: true });
    }
  });

  applyHashChange({ recordHistory: false });
  bootData();
}

init();
