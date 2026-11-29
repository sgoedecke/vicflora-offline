const SVG_NS = 'http://www.w3.org/2000/svg';

export function ringToPath(flat) {
  if (!Array.isArray(flat) || flat.length < 6) return '';
  let d = `M${flat[0]} ${flat[1]}`;
  for (let i = 2; i < flat.length; i += 2) {
    d += `L${flat[i]} ${flat[i + 1]}`;
  }
  return `${d}Z`;
}

export function polygonsToPath(polygons) {
  if (!Array.isArray(polygons)) return '';
  const parts = [];
  for (const poly of polygons) {
    for (const ring of poly) {
      const seg = ringToPath(ring);
      if (seg) parts.push(seg);
    }
  }
  return parts.join('');
}

export function projectCoords(lat, lon, projection) {
  if (!projection || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const { minLon, maxLon, minLat, maxLat, cosLat, scale, pad } = projection;
  if (lon < minLon || lon > maxLon || lat < minLat || lat > maxLat) return null;
  return {
    x: (lon - minLon) * cosLat * scale + pad,
    y: (maxLat - lat) * scale + pad
  };
}

export function unprojectPoint(x, y, projection) {
  if (!projection || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  const { minLon, maxLon, minLat, maxLat, cosLat, scale, pad } = projection;
  if (!Number.isFinite(cosLat) || !Number.isFinite(scale) || cosLat === 0 || scale === 0) return null;
  const lon = (x - pad) / (cosLat * scale) + minLon;
  const lat = maxLat - (y - pad) / scale;
  if (lon < minLon || lon > maxLon || lat < minLat || lat > maxLat) return null;
  return { lat, lon };
}

export function pointInRing(x, y, flat) {
  if (!Array.isArray(flat) || flat.length < 6) return false;
  let inside = false;
  const n = flat.length;
  for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
    const xi = flat[i];
    const yi = flat[i + 1];
    const xj = flat[j];
    const yj = flat[j + 1];
    const intersects = (yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

export function pointInRegion(x, y, region) {
  if (!region?.polygons?.length) return false;
  for (const poly of region.polygons) {
    if (!poly.length || !pointInRing(x, y, poly[0])) continue;
    let inHole = false;
    for (let h = 1; h < poly.length; h += 1) {
      if (pointInRing(x, y, poly[h])) {
        inHole = true;
        break;
      }
    }
    if (!inHole) return true;
  }
  return false;
}

export function findRegionAtPoint(x, y, regions) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Array.isArray(regions)) return null;
  for (const region of regions) {
    if (pointInRegion(x, y, region)) return region;
  }
  return null;
}

function ringMetrics(flat) {
  if (!Array.isArray(flat) || flat.length < 6) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let twiceArea = 0;
  let cxSum = 0;
  let cySum = 0;
  const n = flat.length;
  for (let i = 0; i < n; i += 2) {
    const x0 = flat[i];
    const y0 = flat[i + 1];
    const next = (i + 2) % n;
    const x1 = flat[next];
    const y1 = flat[next + 1];
    if (x0 < minX) minX = x0;
    if (x0 > maxX) maxX = x0;
    if (y0 < minY) minY = y0;
    if (y0 > maxY) maxY = y0;
    const cross = x0 * y1 - x1 * y0;
    twiceArea += cross;
    cxSum += (x0 + x1) * cross;
    cySum += (y0 + y1) * cross;
  }
  const area = Math.abs(twiceArea) / 2;
  const cx = twiceArea !== 0 ? cxSum / (3 * twiceArea) : (minX + maxX) / 2;
  const cy = twiceArea !== 0 ? cySum / (3 * twiceArea) : (minY + maxY) / 2;
  return { area, minX, maxX, minY, maxY, cx, cy };
}

export function findRegionInteriorPoint(region) {
  if (!region?.polygons?.length) return null;

  let bestPoly = null;
  let bestMetrics = null;
  for (const poly of region.polygons) {
    const metrics = ringMetrics(poly?.[0]);
    if (!metrics) continue;
    if (!bestMetrics || metrics.area > bestMetrics.area) {
      bestMetrics = metrics;
      bestPoly = poly;
    }
  }
  if (!bestPoly || !bestMetrics) return null;

  if (pointInRegion(bestMetrics.cx, bestMetrics.cy, region)) {
    return { x: bestMetrics.cx, y: bestMetrics.cy };
  }

  const midX = (bestMetrics.minX + bestMetrics.maxX) / 2;
  const midY = (bestMetrics.minY + bestMetrics.maxY) / 2;
  if (pointInRegion(midX, midY, region)) {
    return { x: midX, y: midY };
  }

  // Scan horizontal lines across the largest polygon and pick the midpoint
  // of the widest interior segment (handles concave and holed polygons).
  const steps = 16;
  let widestSpan = -1;
  let bestPoint = null;
  for (let s = 1; s < steps; s += 1) {
    const y = bestMetrics.minY + ((bestMetrics.maxY - bestMetrics.minY) * s) / steps;
    const xs = [];
    for (const ring of bestPoly) {
      if (!Array.isArray(ring) || ring.length < 6) continue;
      const n = ring.length;
      for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
        const xi = ring[i];
        const yi = ring[i + 1];
        const xj = ring[j];
        const yj = ring[j + 1];
        if ((yi > y) !== (yj > y)) {
          xs.push(((xj - xi) * (y - yi)) / (yj - yi) + xi);
        }
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const span = xs[k + 1] - xs[k];
      if (span <= widestSpan) continue;
      const candidateX = (xs[k] + xs[k + 1]) / 2;
      if (pointInRegion(candidateX, y, region)) {
        widestSpan = span;
        bestPoint = { x: candidateX, y };
      }
    }
  }

  return bestPoint;
}

export function normalizeTaxonBioregions(bioregions, fallbackCodes = []) {
  const statusByCode = new Map();
  let native = 0;
  let introduced = 0;
  let uncertain = 0;
  let present = 0;

  if (bioregions && typeof bioregions === 'object') {
    for (const code of bioregions.n || []) {
      if (!statusByCode.has(code)) {
        statusByCode.set(code, 'native');
        native += 1;
      }
    }
    for (const code of bioregions.i || []) {
      if (!statusByCode.has(code)) {
        statusByCode.set(code, 'introduced');
        introduced += 1;
      }
    }
    for (const code of bioregions.u || []) {
      if (!statusByCode.has(code)) {
        statusByCode.set(code, 'uncertain');
        uncertain += 1;
      }
    }
  } else if (Array.isArray(fallbackCodes)) {
    for (const raw of fallbackCodes) {
      const code = String(raw || '').trim();
      if (code && !statusByCode.has(code)) {
        statusByCode.set(code, 'present');
        present += 1;
      }
    }
  }

  return {
    statusByCode,
    counts: {
      native,
      introduced,
      uncertain,
      present,
      total: statusByCode.size
    }
  };
}

export function extractRegionCodesFromContainer(container) {
  if (!container) return [];
  return Array.from(container.querySelectorAll('.region'))
    .map(el => el.textContent.trim())
    .filter(Boolean);
}

export const LOCATION_STORAGE_KEY = 'vicflora-user-location';

function getDefaultStorage() {
  try {
    return globalThis.localStorage || null;
  } catch {
    return null;
  }
}

export function sanitizeStoredLocation(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const lat = Number(raw.lat);
  const lon = Number(raw.lon);
  const source = raw.source === 'gps' || raw.source === 'manual' ? raw.source : null;
  const bioregionCode = typeof raw.bioregionCode === 'string' ? raw.bioregionCode.trim() : '';
  const bioregionName = typeof raw.bioregionName === 'string' ? raw.bioregionName.trim() : '';
  if (!source || !Number.isFinite(lat) || !Number.isFinite(lon) || !bioregionCode) return null;
  const updatedAt = Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : Date.now();
  return {
    version: 1,
    source,
    lat,
    lon,
    bioregionCode,
    bioregionName: bioregionName || bioregionCode,
    updatedAt
  };
}

// Explicit, opt-in user location store backed by localStorage.
// Never requests browser geolocation automatically: GPS is only invoked when
// the user explicitly calls requestGpsLocation() from the Set my location view.
export class LocationTracker {
  constructor({
    storage = undefined,
    navigatorObj = typeof navigator !== 'undefined' ? navigator : null,
    windowObj = typeof window !== 'undefined' ? window : null
  } = {}) {
    this.storage = storage === undefined ? getDefaultStorage() : storage;
    this.navigator = navigatorObj;
    this.window = windowObj;
    this.location = this.loadFromStorage();
    this.gpsPending = false;
    this.requestSeq = 0;
    this.listeners = new Set();

    if (this.window?.addEventListener) {
      this._onStorage = event => {
        if (event.key !== null && event.key !== LOCATION_STORAGE_KEY) return;
        this.location = this.loadFromStorage();
        this.notify();
      };
      this.window.addEventListener('storage', this._onStorage);
    }
  }

  get coords() {
    return this.location ? { lat: this.location.lat, lon: this.location.lon } : null;
  }

  getLocation() {
    return this.location ? { ...this.location } : null;
  }

  isSupported() {
    return Boolean(this.navigator?.geolocation);
  }

  loadFromStorage() {
    if (!this.storage) return null;
    try {
      const raw = this.storage.getItem(LOCATION_STORAGE_KEY);
      if (!raw) return null;
      return sanitizeStoredLocation(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  persistToStorage(loc) {
    if (!this.storage) return;
    try {
      if (loc) {
        this.storage.setItem(LOCATION_STORAGE_KEY, JSON.stringify(loc));
      } else {
        this.storage.removeItem(LOCATION_STORAGE_KEY);
      }
    } catch {
      // Ignore private-mode or quota storage errors; keep in-memory state.
    }
  }

  pruneDisconnected() {
    for (const entry of this.listeners) {
      if (entry.isAlive && !entry.isAlive()) {
        this.listeners.delete(entry);
      }
    }
  }

  subscribe(listener, isAlive = null) {
    this.pruneDisconnected();
    const entry = { listener, isAlive };
    this.listeners.add(entry);
    return () => this.listeners.delete(entry);
  }

  notify() {
    const snapshot = this.getLocation();
    for (const entry of Array.from(this.listeners)) {
      if (entry.isAlive && !entry.isAlive()) {
        this.listeners.delete(entry);
        continue;
      }
      entry.listener(snapshot);
    }
  }

  saveLocation(loc) {
    const clean = sanitizeStoredLocation(loc);
    if (!clean) return null;
    this.location = clean;
    this.persistToStorage(clean);
    this.notify();
    return this.getLocation();
  }

  clearLocation() {
    this.requestSeq += 1;
    this.gpsPending = false;
    this.location = null;
    this.persistToStorage(null);
    this.notify();
  }

  setManualPoint(x, y, bioregionData) {
    const regions = bioregionData?.regions;
    const projection = bioregionData?.projection;
    if (!Array.isArray(regions) || !projection) {
      return { ok: false, reason: 'no-map-data' };
    }
    const region = findRegionAtPoint(x, y, regions);
    if (!region) {
      return { ok: false, reason: 'outside-victoria' };
    }
    const coords = unprojectPoint(x, y, projection);
    if (!coords) {
      return { ok: false, reason: 'outside-victoria' };
    }
    this.requestSeq += 1;
    this.gpsPending = false;
    const location = this.saveLocation({
      version: 1,
      source: 'manual',
      lat: coords.lat,
      lon: coords.lon,
      bioregionCode: region.code,
      bioregionName: region.name,
      updatedAt: Date.now()
    });
    return { ok: true, location };
  }

  setManualRegion(code, bioregionData) {
    const regions = bioregionData?.regions;
    const projection = bioregionData?.projection;
    if (!Array.isArray(regions) || !projection) {
      return { ok: false, reason: 'no-map-data' };
    }
    const region = regions.find(r => r.code === code);
    if (!region) {
      return { ok: false, reason: 'unknown-region' };
    }
    const pt = findRegionInteriorPoint(region);
    const coords = pt ? unprojectPoint(pt.x, pt.y, projection) : null;
    if (!coords) {
      return { ok: false, reason: 'invalid-region' };
    }
    this.requestSeq += 1;
    this.gpsPending = false;
    const location = this.saveLocation({
      version: 1,
      source: 'manual',
      lat: coords.lat,
      lon: coords.lon,
      bioregionCode: region.code,
      bioregionName: region.name,
      updatedAt: Date.now()
    });
    return { ok: true, location };
  }

  getPositionOnce(options) {
    return new Promise((resolve, reject) => {
      this.navigator.geolocation.getCurrentPosition(resolve, reject, options);
    });
  }

  async acquirePosition() {
    try {
      // High accuracy wakes hardware GPS when offline on phones.
      return await this.getPositionOnce({
        enableHighAccuracy: true,
        timeout: 10000,
        maximumAge: 60000
      });
    } catch (err) {
      if (err?.code === 1) throw err;
      return this.getPositionOnce({
        enableHighAccuracy: false,
        timeout: 15000,
        maximumAge: 60000
      });
    }
  }

  async requestGpsLocation(bioregionData) {
    if (!this.isSupported()) {
      return { ok: false, reason: 'unsupported' };
    }
    const regions = bioregionData?.regions;
    const projection = bioregionData?.projection;
    if (!Array.isArray(regions) || !projection) {
      return { ok: false, reason: 'no-map-data' };
    }

    const seq = ++this.requestSeq;
    this.gpsPending = true;
    try {
      const pos = await this.acquirePosition();
      if (seq !== this.requestSeq) {
        return { ok: false, reason: 'superseded' };
      }
      const lat = pos?.coords?.latitude;
      const lon = pos?.coords?.longitude;
      const pt = projectCoords(lat, lon, projection);
      const region = pt ? findRegionAtPoint(pt.x, pt.y, regions) : null;
      if (!pt || !region) {
        return { ok: false, reason: 'outside-victoria' };
      }
      const location = this.saveLocation({
        version: 1,
        source: 'gps',
        lat,
        lon,
        bioregionCode: region.code,
        bioregionName: region.name,
        updatedAt: Date.now()
      });
      return { ok: true, location };
    } catch (err) {
      if (seq !== this.requestSeq) {
        return { ok: false, reason: 'superseded' };
      }
      let reason = 'error';
      if (err?.code === 1) reason = 'denied';
      else if (err?.code === 2) reason = 'unavailable';
      else if (err?.code === 3) reason = 'timeout';
      return { ok: false, reason, error: err };
    } finally {
      if (seq === this.requestSeq) {
        this.gpsPending = false;
      }
    }
  }
}

export const locationTracker = new LocationTracker();

let bioregionsPromise = null;
let bioregionsCache = null;

export function ensureBioregionsLoaded(fetchImpl = fetch) {
  if (bioregionsCache) return Promise.resolve(bioregionsCache);
  if (!bioregionsPromise) {
    bioregionsPromise = fetchImpl('./data/bioregions.json')
      .then(res => {
        if (!res.ok) throw new Error(`Failed to load bioregions: ${res.status}`);
        return res.json();
      })
      .then(data => {
        bioregionsCache = data;
        return data;
      })
      .catch(error => {
        bioregionsPromise = null;
        console.warn('Could not load bioregions map data:', error);
        return null;
      });
  }
  return bioregionsPromise;
}

function createSvgElement(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function clientToSvgPoint(svg, clientX, clientY, projection) {
  if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return null;
  if (typeof svg.getScreenCTM === 'function') {
    const ctm = svg.getScreenCTM();
    if (ctm && typeof ctm.inverse === 'function') {
      const inv = ctm.inverse();
      if (typeof DOMPoint === 'function') {
        const pt = new DOMPoint(clientX, clientY).matrixTransform(inv);
        if (Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
          return { x: pt.x, y: pt.y };
        }
      } else if (typeof svg.createSVGPoint === 'function') {
        const pt = svg.createSVGPoint();
        pt.x = clientX;
        pt.y = clientY;
        const transformed = pt.matrixTransform(inv);
        if (Number.isFinite(transformed.x) && Number.isFinite(transformed.y)) {
          return { x: transformed.x, y: transformed.y };
        }
      }
    }
  }
  const rect = svg.getBoundingClientRect?.();
  if (!rect || rect.width <= 0 || rect.height <= 0) return null;
  return {
    x: ((clientX - rect.left) / rect.width) * projection.width,
    y: ((clientY - rect.top) / rect.height) * projection.height
  };
}

export function createBioregionMap(bioregionData, taxonBioregions, { proseContainer = null, tracker = locationTracker } = {}) {
  if (!bioregionData?.regions?.length || !bioregionData?.projection) return null;

  const fallbackCodes = extractRegionCodesFromContainer(proseContainer);
  const { statusByCode, counts } = normalizeTaxonBioregions(taxonBioregions, fallbackCodes);
  if (!counts.total) return null;

  const { regions, projection } = bioregionData;

  const card = document.createElement('div');
  card.className = 'bioregion-map-card';

  const stage = document.createElement('div');
  stage.className = 'bioregion-map-stage';

  const svg = createSvgElement('svg', {
    class: 'bioregion-map-svg',
    viewBox: `0 0 ${projection.width} ${projection.height}`,
    role: 'img',
    'aria-label': 'Victorian bioregion distribution map'
  });

  const regionsLayer = createSvgElement('g', { class: 'bioregion-layer' });
  const userLayer = createSvgElement('g', { class: 'bioregion-user-layer', hidden: 'true' });

  const userHalo = createSvgElement('circle', { class: 'bioregion-user-halo', r: '20' });
  const userDot = createSvgElement('circle', { class: 'bioregion-user-dot', r: '9' });
  userLayer.append(userHalo, userDot);

  // Render absent regions first so recorded regions draw cleanly on top along shared edges.
  const orderedRegions = [...regions].sort((a, b) => {
    const aPresent = statusByCode.has(a.code) ? 1 : 0;
    const bPresent = statusByCode.has(b.code) ? 1 : 0;
    return aPresent - bPresent;
  });

  for (const region of orderedRegions) {
    const status = statusByCode.get(region.code) || 'absent';
    const path = createSvgElement('path', {
      d: polygonsToPath(region.polygons),
      'fill-rule': 'evenodd',
      class: 'bioregion-shape',
      'data-code': region.code,
      'data-status': status
    });
    regionsLayer.append(path);
  }

  svg.append(regionsLayer, userLayer);
  stage.append(svg);

  const legend = document.createElement('div');
  legend.className = 'bioregion-legend';

  const legendItems = [];
  if (counts.native) legendItems.push({ status: 'native', label: 'Native' });
  if (counts.introduced) legendItems.push({ status: 'introduced', label: 'Introduced' });
  if (counts.uncertain) legendItems.push({ status: 'uncertain', label: 'Uncertain' });
  if (counts.present) legendItems.push({ status: 'present', label: 'Recorded' });
  legendItems.push({ status: 'absent', label: 'Not recorded' });

  for (const item of legendItems) {
    const entry = document.createElement('span');
    entry.className = 'bioregion-legend-item';
    const swatch = document.createElement('span');
    swatch.className = `bioregion-swatch bioregion-swatch--${item.status}`;
    entry.append(swatch, document.createTextNode(item.label));
    legend.append(entry);
  }

  const userLegendItem = document.createElement('a');
  userLegendItem.className = 'bioregion-legend-item bioregion-legend-user bioregion-location-link';
  userLegendItem.href = '#/location';
  userLegendItem.title = 'Change your saved location';
  userLegendItem.hidden = true;
  const userSwatch = document.createElement('span');
  userSwatch.className = 'bioregion-swatch bioregion-swatch--user';
  userLegendItem.append(userSwatch, document.createTextNode('You'));
  legend.append(userLegendItem);

  const setLocationLink = document.createElement('a');
  setLocationLink.className = 'bioregion-legend-item bioregion-location-link';
  setLocationLink.href = '#/location';
  setLocationLink.textContent = 'Set location';
  legend.append(setLocationLink);

  let unsubscribe = null;

  function updateLocation(loc) {
    if (!card.isConnected) {
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
      return;
    }

    const userPoint = loc ? projectCoords(loc.lat, loc.lon, projection) : null;
    const userRegion = userPoint ? findRegionAtPoint(userPoint.x, userPoint.y, regions) : null;

    if (userPoint && userRegion) {
      userHalo.setAttribute('cx', userPoint.x.toFixed(1));
      userHalo.setAttribute('cy', userPoint.y.toFixed(1));
      userDot.setAttribute('cx', userPoint.x.toFixed(1));
      userDot.setAttribute('cy', userPoint.y.toFixed(1));
      userLayer.removeAttribute('hidden');
      userLegendItem.hidden = false;
      userLegendItem.title = `Your location: ${userRegion.name} (click to change)`;
      setLocationLink.hidden = true;
    } else {
      userLayer.setAttribute('hidden', 'true');
      userLegendItem.hidden = true;
      setLocationLink.hidden = false;
    }
  }

  card.append(stage, legend);

  queueMicrotask(() => {
    if (!card.isConnected) return;
    updateLocation(tracker.getLocation ? tracker.getLocation() : tracker.coords);
    unsubscribe = tracker.subscribe(updateLocation, () => card.isConnected);
  });

  return card;
}

export function createLocationPickerMap(
  bioregionData,
  { tracker = locationTracker, onSelect = null, onOutsideClick = null } = {}
) {
  if (!bioregionData?.regions?.length || !bioregionData?.projection) return null;

  const { regions, projection } = bioregionData;

  const card = document.createElement('div');
  card.className = 'bioregion-map-card location-picker-card';

  const stage = document.createElement('div');
  stage.className = 'bioregion-map-stage';

  const svg = createSvgElement('svg', {
    class: 'bioregion-map-svg location-picker-svg',
    viewBox: `0 0 ${projection.width} ${projection.height}`,
    role: 'application',
    'aria-label': 'Map of Victoria. Tap or click anywhere inside Victoria to set your location.'
  });

  const regionsLayer = createSvgElement('g', { class: 'bioregion-layer location-picker-layer' });
  const userLayer = createSvgElement('g', { class: 'bioregion-user-layer', hidden: 'true' });

  const userHalo = createSvgElement('circle', { class: 'bioregion-user-halo', r: '20' });
  const userDot = createSvgElement('circle', { class: 'bioregion-user-dot', r: '9' });
  userLayer.append(userHalo, userDot);

  const regionPaths = new Map();
  for (const region of regions) {
    const path = createSvgElement('path', {
      d: polygonsToPath(region.polygons),
      'fill-rule': 'evenodd',
      class: 'bioregion-shape location-picker-region',
      'data-code': region.code
    });
    regionPaths.set(region.code, path);
    regionsLayer.append(path);
  }

  svg.append(regionsLayer, userLayer);
  stage.append(svg);

  let unsubscribe = null;
  let selectedPath = null;

  function renderLocation(loc) {
    if (!card.isConnected) {
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
      return;
    }

    const pt = loc ? projectCoords(loc.lat, loc.lon, projection) : null;
    const region = pt
      ? (loc?.bioregionCode && regions.find(r => r.code === loc.bioregionCode)) ||
        findRegionAtPoint(pt.x, pt.y, regions)
      : null;

    const nextSelectedPath = pt && region ? regionPaths.get(region.code) || null : null;
    if (selectedPath && selectedPath !== nextSelectedPath) {
      selectedPath.classList.remove('is-selected');
      selectedPath.removeAttribute('data-selected');
    }
    if (nextSelectedPath) {
      nextSelectedPath.classList.add('is-selected');
      nextSelectedPath.setAttribute('data-selected', 'true');
      // Raise the selected region to the top of the layer so its highlight stroke isn't clipped by neighbors.
      if (regionsLayer.lastChild !== nextSelectedPath) {
        regionsLayer.append(nextSelectedPath);
      }
    }
    selectedPath = nextSelectedPath;

    if (pt && region) {
      userHalo.setAttribute('cx', pt.x.toFixed(1));
      userHalo.setAttribute('cy', pt.y.toFixed(1));
      userDot.setAttribute('cx', pt.x.toFixed(1));
      userDot.setAttribute('cy', pt.y.toFixed(1));
      userLayer.removeAttribute('hidden');
    } else {
      userLayer.setAttribute('hidden', 'true');
    }
  }

  svg.addEventListener('click', event => {
    const pt = clientToSvgPoint(svg, event.clientX, event.clientY, projection);
    if (!pt) return;
    const result = tracker.setManualPoint(pt.x, pt.y, bioregionData);
    if (result.ok) {
      onSelect?.(result.location);
    } else if (result.reason === 'outside-victoria') {
      onOutsideClick?.();
    }
  });

  card.append(stage);

  queueMicrotask(() => {
    if (!card.isConnected) return;
    renderLocation(tracker.getLocation ? tracker.getLocation() : tracker.coords);
    unsubscribe = tracker.subscribe(renderLocation, () => card.isConnected);
  });

  return card;
}
