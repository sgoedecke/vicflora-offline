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

export const KM_PER_DEG_LAT = 111.32;
export const MAX_AREA_RADIUS_KM = 200;

export function normalizeRadiusKm(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.min(MAX_AREA_RADIUS_KM, Math.round(num));
}

export function kmToSvgRadius(radiusKm, projection) {
  const km = normalizeRadiusKm(radiusKm);
  if (!km || !projection || !Number.isFinite(projection.scale) || projection.scale <= 0) return 0;
  return (km / KM_PER_DEG_LAT) * projection.scale;
}

export function pointToSegmentDistSq(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    const ex = px - x1;
    const ey = py - y1;
    return ex * ex + ey * ey;
  }
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  const ex = px - projX;
  const ey = py - projY;
  return ex * ex + ey * ey;
}

function ringWithinRadius(cx, cy, radiusSq, flat) {
  if (!Array.isArray(flat) || flat.length < 6) return false;
  const n = flat.length;
  for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
    if (pointToSegmentDistSq(cx, cy, flat[j], flat[j + 1], flat[i], flat[i + 1]) <= radiusSq) {
      return true;
    }
  }
  return false;
}

export function circleIntersectsRegion(cx, cy, radiusSvg, region) {
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || !region?.polygons?.length) return false;
  if (pointInRegion(cx, cy, region)) return true;
  if (!Number.isFinite(radiusSvg) || radiusSvg <= 0) return false;
  const radiusSq = radiusSvg * radiusSvg;
  for (const poly of region.polygons) {
    for (const ring of poly) {
      if (ringWithinRadius(cx, cy, radiusSq, ring)) return true;
    }
  }
  return false;
}

export function findRegionsInCircle(cx, cy, radiusKm, bioregionData) {
  const regions = bioregionData?.regions;
  const projection = bioregionData?.projection;
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Array.isArray(regions) || !projection) {
    return [];
  }
  const centerRegion = findRegionAtPoint(cx, cy, regions);
  const radiusSvg = kmToSvgRadius(radiusKm, projection);
  if (radiusSvg <= 0) {
    return centerRegion ? [centerRegion] : [];
  }
  const matches = [];
  for (const region of regions) {
    if (circleIntersectsRegion(cx, cy, radiusSvg, region)) {
      matches.push(region);
    }
  }
  matches.sort((a, b) => {
    if (centerRegion) {
      if (a.code === centerRegion.code) return -1;
      if (b.code === centerRegion.code) return 1;
    }
    return a.name.localeCompare(b.name);
  });
  return matches;
}

export function getLocationBioregionCodes(loc) {
  if (!loc) return [];
  if (Array.isArray(loc.bioregionCodes) && loc.bioregionCodes.length) {
    return loc.bioregionCodes;
  }
  return loc.bioregionCode ? [loc.bioregionCode] : [];
}

export function getLocationBioregionNames(loc) {
  if (!loc) return [];
  if (Array.isArray(loc.bioregionNames) && loc.bioregionNames.length) {
    return loc.bioregionNames;
  }
  return loc.bioregionName ? [loc.bioregionName] : loc.bioregionCode ? [loc.bioregionCode] : [];
}

export function formatLocationAreaLabel(loc) {
  if (!loc) return '';
  const codes = getLocationBioregionCodes(loc);
  const radiusKm = normalizeRadiusKm(loc.radiusKm);
  if (radiusKm > 0 && codes.length > 1) {
    return `${radiusKm} km around ${loc.bioregionName} (${codes.length} bioregions)`;
  }
  if (codes.length > 1) {
    return `${loc.bioregionName} + ${codes.length - 1} more`;
  }
  return loc.bioregionName || loc.bioregionCode || '';
}

export function formatLocationShortLabel(loc) {
  if (!loc) return '';
  const codes = getLocationBioregionCodes(loc);
  if (codes.length > 1) {
    return `${loc.bioregionName} +${codes.length - 1}`;
  }
  return loc.bioregionName || loc.bioregionCode || '';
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
  const radiusKm = normalizeRadiusKm(raw.radiusKm);
  const rawCodes = Array.isArray(raw.bioregionCodes)
    ? raw.bioregionCodes.map(c => String(c || '').trim()).filter(Boolean)
    : [];
  const rawNames = Array.isArray(raw.bioregionNames)
    ? raw.bioregionNames.map(n => String(n || '').trim()).filter(Boolean)
    : [];
  const bioregionCodes = [];
  const bioregionNames = [];
  const seen = new Set();
  const primaryName = bioregionName || bioregionCode;
  if (rawCodes.length) {
    for (let i = 0; i < rawCodes.length; i += 1) {
      const code = rawCodes[i];
      if (seen.has(code)) continue;
      seen.add(code);
      bioregionCodes.push(code);
      bioregionNames.push(rawNames[i] || (code === bioregionCode ? primaryName : code));
    }
  }
  if (!seen.has(bioregionCode)) {
    bioregionCodes.unshift(bioregionCode);
    bioregionNames.unshift(primaryName);
  }
  const updatedAt = Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : Date.now();
  return {
    version: 1,
    source,
    lat,
    lon,
    bioregionCode,
    bioregionName: primaryName,
    radiusKm,
    bioregionCodes,
    bioregionNames,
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
    return this.location
      ? {
          ...this.location,
          bioregionCodes: [...this.location.bioregionCodes],
          bioregionNames: [...this.location.bioregionNames]
        }
      : null;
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

  setManualPoint(x, y, bioregionData, { radiusKm = undefined } = {}) {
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
    const effectiveRadius = normalizeRadiusKm(
      radiusKm !== undefined ? radiusKm : this.location?.radiusKm || 0
    );
    const covered = findRegionsInCircle(x, y, effectiveRadius, bioregionData);
    const areaRegions = covered.length ? covered : [region];
    this.requestSeq += 1;
    this.gpsPending = false;
    const location = this.saveLocation({
      version: 1,
      source: 'manual',
      lat: coords.lat,
      lon: coords.lon,
      bioregionCode: region.code,
      bioregionName: region.name,
      radiusKm: effectiveRadius,
      bioregionCodes: areaRegions.map(r => r.code),
      bioregionNames: areaRegions.map(r => r.name),
      updatedAt: Date.now()
    });
    return { ok: true, location };
  }

  setRadiusKm(radiusKm, bioregionData) {
    const regions = bioregionData?.regions;
    const projection = bioregionData?.projection;
    if (!Array.isArray(regions) || !projection) {
      return { ok: false, reason: 'no-map-data' };
    }
    if (!this.location) {
      return { ok: false, reason: 'no-location' };
    }
    const pt = projectCoords(this.location.lat, this.location.lon, projection);
    if (!pt) {
      return { ok: false, reason: 'outside-victoria' };
    }
    const centerRegion =
      regions.find(r => r.code === this.location.bioregionCode) ||
      findRegionAtPoint(pt.x, pt.y, regions);
    if (!centerRegion) {
      return { ok: false, reason: 'outside-victoria' };
    }
    const nextRadius = normalizeRadiusKm(radiusKm);
    const covered = findRegionsInCircle(pt.x, pt.y, nextRadius, bioregionData);
    const areaRegions = covered.length ? covered : [centerRegion];
    const location = this.saveLocation({
      ...this.location,
      bioregionCode: centerRegion.code,
      bioregionName: centerRegion.name,
      radiusKm: nextRadius,
      bioregionCodes: areaRegions.map(r => r.code),
      bioregionNames: areaRegions.map(r => r.name),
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
      radiusKm: 0,
      bioregionCodes: [region.code],
      bioregionNames: [region.name],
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

  async requestGpsLocation(bioregionData, { radiusKm = undefined } = {}) {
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
      const effectiveRadius = normalizeRadiusKm(
        radiusKm !== undefined ? radiusKm : this.location?.radiusKm || 0
      );
      const covered = findRegionsInCircle(pt.x, pt.y, effectiveRadius, bioregionData);
      const areaRegions = covered.length ? covered : [region];
      const location = this.saveLocation({
        version: 1,
        source: 'gps',
        lat,
        lon,
        bioregionCode: region.code,
        bioregionName: region.name,
        radiusKm: effectiveRadius,
        bioregionCodes: areaRegions.map(r => r.code),
        bioregionNames: areaRegions.map(r => r.name),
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

  const userRadius = createSvgElement('circle', { class: 'bioregion-radius-circle', hidden: 'true' });
  const userHalo = createSvgElement('circle', { class: 'bioregion-user-halo', r: '20' });
  const userDot = createSvgElement('circle', { class: 'bioregion-user-dot', r: '9' });
  userLayer.append(userRadius, userHalo, userDot);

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
      const radiusSvg = kmToSvgRadius(loc?.radiusKm, projection);
      if (radiusSvg > 0) {
        userRadius.setAttribute('cx', userPoint.x.toFixed(1));
        userRadius.setAttribute('cy', userPoint.y.toFixed(1));
        userRadius.setAttribute('r', radiusSvg.toFixed(1));
        userRadius.removeAttribute('hidden');
        userHalo.setAttribute('hidden', 'true');
      } else {
        userRadius.setAttribute('hidden', 'true');
        userHalo.setAttribute('cx', userPoint.x.toFixed(1));
        userHalo.setAttribute('cy', userPoint.y.toFixed(1));
        userHalo.removeAttribute('hidden');
      }
      userDot.setAttribute('cx', userPoint.x.toFixed(1));
      userDot.setAttribute('cy', userPoint.y.toFixed(1));
      userLayer.removeAttribute('hidden');
      userLegendItem.hidden = false;
      const areaLabel = formatLocationAreaLabel(loc) || userRegion.name;
      userLegendItem.title = `Your location: ${areaLabel} (click to change)`;
      setLocationLink.hidden = true;
    } else {
      userLayer.setAttribute('hidden', 'true');
      userRadius.setAttribute('hidden', 'true');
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
  { tracker = locationTracker, getRadiusKm = null, onSelect = null, onOutsideClick = null } = {}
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
    'aria-label': 'Map of Victoria. Tap or click anywhere inside Victoria to set your location or area.'
  });

  const regionsLayer = createSvgElement('g', { class: 'bioregion-layer location-picker-layer' });
  const userLayer = createSvgElement('g', { class: 'bioregion-user-layer', hidden: 'true' });

  const userRadius = createSvgElement('circle', { class: 'bioregion-radius-circle', hidden: 'true' });
  const userHalo = createSvgElement('circle', { class: 'bioregion-user-halo', r: '20' });
  const userDot = createSvgElement('circle', { class: 'bioregion-user-dot', r: '9' });
  userLayer.append(userRadius, userHalo, userDot);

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
  let selectedPaths = new Set();

  function renderLocation(loc) {
    if (!card.isConnected) {
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
      return;
    }

    const pt = loc ? projectCoords(loc.lat, loc.lon, projection) : null;
    const centerRegion = pt
      ? (loc?.bioregionCode && regions.find(r => r.code === loc.bioregionCode)) ||
        findRegionAtPoint(pt.x, pt.y, regions)
      : null;

    const radiusKm = normalizeRadiusKm(loc?.radiusKm);
    const radiusSvg = pt && centerRegion ? kmToSvgRadius(radiusKm, projection) : 0;

    let selectedCodes = [];
    if (pt && centerRegion) {
      const storedCodes = getLocationBioregionCodes(loc).filter(code => regionPaths.has(code));
      if (storedCodes.length) {
        selectedCodes = storedCodes;
      } else if (radiusSvg > 0) {
        selectedCodes = findRegionsInCircle(pt.x, pt.y, radiusKm, bioregionData).map(r => r.code);
      } else {
        selectedCodes = [centerRegion.code];
      }
    }

    const nextSelectedPaths = new Set(
      selectedCodes.map(code => regionPaths.get(code)).filter(Boolean)
    );
    for (const prevPath of selectedPaths) {
      if (!nextSelectedPaths.has(prevPath)) {
        prevPath.classList.remove('is-selected');
        prevPath.removeAttribute('data-selected');
      }
    }
    for (const path of nextSelectedPaths) {
      path.classList.add('is-selected');
      path.setAttribute('data-selected', 'true');
      // Raise highlighted regions above adjacent silhouettes so borders draw cleanly.
      regionsLayer.append(path);
    }
    selectedPaths = nextSelectedPaths;

    if (pt && centerRegion) {
      if (radiusSvg > 0) {
        userRadius.setAttribute('cx', pt.x.toFixed(1));
        userRadius.setAttribute('cy', pt.y.toFixed(1));
        userRadius.setAttribute('r', radiusSvg.toFixed(1));
        userRadius.removeAttribute('hidden');
        userHalo.setAttribute('hidden', 'true');
      } else {
        userRadius.setAttribute('hidden', 'true');
        userHalo.setAttribute('cx', pt.x.toFixed(1));
        userHalo.setAttribute('cy', pt.y.toFixed(1));
        userHalo.removeAttribute('hidden');
      }
      userDot.setAttribute('cx', pt.x.toFixed(1));
      userDot.setAttribute('cy', pt.y.toFixed(1));
      userLayer.removeAttribute('hidden');
    } else {
      userLayer.setAttribute('hidden', 'true');
      userRadius.setAttribute('hidden', 'true');
    }
  }

  function selectAtClientPoint(clientX, clientY, { reportOutside = true } = {}) {
    const pt = clientToSvgPoint(svg, clientX, clientY, projection);
    if (!pt) return;
    const radiusKm = typeof getRadiusKm === 'function' ? getRadiusKm() : undefined;
    const result = tracker.setManualPoint(pt.x, pt.y, bioregionData, { radiusKm });
    if (result.ok) {
      onSelect?.(result.location);
    } else if (reportOutside && result.reason === 'outside-victoria') {
      onOutsideClick?.();
    }
  }

  let dragState = null;
  let suppressNextClick = false;

  svg.addEventListener('pointerdown', event => {
    if (event.pointerType !== 'mouse' || event.button !== 0) return;
    dragState = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      moved: false
    };
  });

  svg.addEventListener('pointermove', event => {
    if (!dragState || event.pointerId !== dragState.pointerId) return;
    if (!dragState.moved) {
      const dx = event.clientX - dragState.startX;
      const dy = event.clientY - dragState.startY;
      if (dx * dx + dy * dy < 16) return;
      dragState.moved = true;
      svg.setPointerCapture?.(event.pointerId);
    }
    selectAtClientPoint(event.clientX, event.clientY, { reportOutside: false });
  });

  function finishDrag(event) {
    if (!dragState || event.pointerId !== dragState.pointerId) return;
    if (dragState.moved) {
      suppressNextClick = true;
      svg.releasePointerCapture?.(event.pointerId);
    }
    dragState = null;
  }

  svg.addEventListener('pointerup', finishDrag);
  svg.addEventListener('pointercancel', finishDrag);

  svg.addEventListener('click', event => {
    if (suppressNextClick) {
      suppressNextClick = false;
      return;
    }
    selectAtClientPoint(event.clientX, event.clientY, { reportOutside: true });
  });

  card.append(stage);

  queueMicrotask(() => {
    if (!card.isConnected) return;
    renderLocation(tracker.getLocation ? tracker.getLocation() : tracker.coords);
    unsubscribe = tracker.subscribe(renderLocation, () => card.isConnected);
  });

  return card;
}
