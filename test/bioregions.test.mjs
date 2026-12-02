import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import {
  ringToPath,
  polygonsToPath,
  projectCoords,
  unprojectPoint,
  pointInRing,
  pointInRegion,
  findRegionAtPoint,
  findRegionInteriorPoint,
  kmToSvgRadius,
  circleIntersectsRegion,
  findRegionsInCircle,
  formatLocationAreaLabel,
  formatLocationShortLabel,
  normalizeTaxonBioregions,
  DENSITY_BUCKETS,
  getDensityLevel,
  computeBioregionNeighbors,
  findNeighborRegions,
  LOCATION_STORAGE_KEY,
  LocationTracker,
  createBioregionMap
} from '../web/public/modules/bioregions.js';

const require = createRequire(import.meta.url);
const { summarizeTaxonBioregions } = require('../scripts/fetch-bioregions.js');
const { regionToWkt, lookupTaxonCount, attachAlaCountsToTaxa } = require('../scripts/fetch-ala-counts.js');

const bioregionsData = JSON.parse(await fs.readFile(new URL('../vicflora-data/bioregions.json', import.meta.url), 'utf8'));

test('bundled bioregions.json has all 28 Victorian bioregions with valid geometry', () => {
  assert.equal(bioregionsData.regions.length, 28);
  assert.ok(bioregionsData.projection.width > 0);
  assert.ok(bioregionsData.projection.height > 0);

  const codes = new Set(bioregionsData.regions.map(r => r.code));
  assert.equal(codes.size, 28);
  for (const expected of ['GipP', 'VVP', 'Wim', 'LoM', 'VAlp', 'WPro', 'OtR', 'Strz']) {
    assert.ok(codes.has(expected), `expected bioregion ${expected}`);
  }
  for (const region of bioregionsData.regions) {
    assert.ok(region.name.length > 0);
    assert.ok(region.polygons.length > 0, `${region.code} has polygons`);
    assert.ok(polygonsToPath(region.polygons).startsWith('M'), `${region.code} converts to SVG path`);
  }
});

test('ringToPath formats flat coordinate arrays into closed SVG paths', () => {
  assert.equal(ringToPath([0, 0, 10, 0, 10, 10]), 'M0 0L10 0L10 10Z');
  assert.equal(ringToPath([0, 0, 10, 0]), '');
});

test('pointInRing and pointInRegion handle outer rings and holes', () => {
  const outer = [0, 0, 100, 0, 100, 100, 0, 100];
  const hole = [30, 30, 70, 30, 70, 70, 30, 70];
  const region = { code: 'Test', name: 'Test', polygons: [[outer, hole]] };

  assert.equal(pointInRing(15, 15, outer), true);
  assert.equal(pointInRing(150, 15, outer), false);
  assert.equal(pointInRegion(15, 15, region), true);
  assert.equal(pointInRegion(50, 50, region), false);
});

test('projectCoords and findRegionAtPoint locate real Victorian places and reject interstate coords', () => {
  const { projection, regions } = bioregionsData;

  const places = [
    // Melbourne CBD
    { lat: -37.8136, lon: 144.9631, expected: 'GipP' },
    // Horsham (Wimmera)
    { lat: -36.7113, lon: 142.1998, expected: 'Wim' },
    // Mt Hotham / Victorian Alps
    { lat: -36.975, lon: 147.133, expected: 'VAlp' },
    // Ballarat (Victorian Volcanic Plain / Central Victorian Uplands boundary — check inland point near Camperdown)
    { lat: -38.233, lon: 143.15, expected: 'VVP' },
    // Wilsons Promontory inland
    { lat: -39.02, lon: 146.37, expected: 'WPro' }
  ];

  for (const place of places) {
    const pt = projectCoords(place.lat, place.lon, projection);
    assert.ok(pt, `expected projected point for ${place.expected}`);
    const region = findRegionAtPoint(pt.x, pt.y, regions);
    assert.equal(region?.code, place.expected);
  }

  // Interstate / overseas coordinates should never plot inside a Victorian bioregion.
  const outside = [
    { name: 'Sydney', lat: -33.8688, lon: 151.2093 },
    { name: 'Hobart', lat: -42.8821, lon: 147.3272 },
    { name: 'Adelaide', lat: -34.9285, lon: 138.6007 },
    { name: 'Canberra', lat: -35.2809, lon: 149.13 }
  ];
  for (const loc of outside) {
    const pt = projectCoords(loc.lat, loc.lon, projection);
    const region = pt ? findRegionAtPoint(pt.x, pt.y, regions) : null;
    assert.equal(region, null, `${loc.name} should not match a Victorian bioregion`);
  }
});

test('normalizeTaxonBioregions supports structured status and HTML fallback codes', () => {
  const mixed = normalizeTaxonBioregions({ n: ['GipP', 'HSF'], i: ['VVP', 'Wim'], u: ['LoM'] });
  assert.equal(mixed.statusByCode.get('GipP'), 'native');
  assert.equal(mixed.statusByCode.get('VVP'), 'introduced');
  assert.equal(mixed.statusByCode.get('LoM'), 'uncertain');
  assert.deepEqual(mixed.counts, { native: 2, introduced: 2, uncertain: 1, present: 0, total: 5 });

  const fallback = normalizeTaxonBioregions(null, ['GleP', 'VVP', 'GleP']);
  assert.equal(fallback.statusByCode.get('GleP'), 'present');
  assert.equal(fallback.statusByCode.get('VVP'), 'present');
  assert.deepEqual(fallback.counts, { native: 0, introduced: 0, uncertain: 0, present: 2, total: 2 });

  const empty = normalizeTaxonBioregions(null, []);
  assert.equal(empty.counts.total, 0);
});

test('summarizeTaxonBioregions filters non-present occurrences and resolves precedence', () => {
  const summary = summarizeTaxonBioregions([
    { bioregionCode: 'GipP', occurrenceStatus: 'PRESENT', establishmentMeans: 'NATIVE' },
    { bioregionCode: 'GipP', occurrenceStatus: 'PRESENT', establishmentMeans: 'INTRODUCED' },
    { bioregionCode: 'HSF', occurrenceStatus: 'PRESENT', establishmentMeans: 'NATIVE_REINTRODUCED' },
    { bioregionCode: 'VVP', occurrenceStatus: 'PRESENT', establishmentMeans: 'INTRODUCED' },
    { bioregionCode: 'Wim', occurrenceStatus: 'EXCLUDED', establishmentMeans: 'INTRODUCED' },
    { bioregionCode: 'LoM', occurrenceStatus: 'DOUBTFUL', establishmentMeans: 'NATIVE' },
    { bioregionCode: 'OtP', occurrenceStatus: 'PRESENT', establishmentMeans: 'UNCERTAIN' }
  ]);
  assert.deepEqual(summary, {
    n: ['GipP', 'HSF'],
    i: ['VVP'],
    u: ['OtP']
  });
  assert.equal(summarizeTaxonBioregions([]), null);
});

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k),
    _map: map
  };
}

test('unprojectPoint inverts projectCoords and findRegionInteriorPoint lands inside all 28 bioregions', () => {
  const { projection, regions } = bioregionsData;

  const sample = { lat: -37.8136, lon: 144.9631 };
  const projected = projectCoords(sample.lat, sample.lon, projection);
  const unprojected = unprojectPoint(projected.x, projected.y, projection);
  assert.ok(Math.abs(unprojected.lat - sample.lat) < 1e-6);
  assert.ok(Math.abs(unprojected.lon - sample.lon) < 1e-6);
  assert.equal(unprojectPoint(-500, -500, projection), null);

  for (const region of regions) {
    const pt = findRegionInteriorPoint(region);
    assert.ok(pt, `expected interior point for ${region.code}`);
    assert.equal(pointInRegion(pt.x, pt.y, region), true, `interior point must fall inside ${region.code}`);
    const coords = unprojectPoint(pt.x, pt.y, projection);
    assert.ok(coords, `interior point for ${region.code} must unproject within Victoria bounds`);
  }
});

test('LocationTracker persists manual selections, never auto-prompts GPS, handles explicit GPS opt-in, and clears cleanly', async () => {
  const storage = createMemoryStorage();
  let geoCalls = 0;
  const fakeNav = {
    geolocation: {
      getCurrentPosition(success) {
        geoCalls += 1;
        success({ coords: { latitude: -37.8136, longitude: 144.9631 } });
      }
    }
  };

  // Creating a tracker and reading/subscribing never triggers geolocation.
  const tracker = new LocationTracker({ storage, navigatorObj: fakeNav, windowObj: null });
  assert.equal(tracker.getLocation(), null);
  assert.equal(geoCalls, 0);

  const updates = [];
  let firstAlive = true;
  tracker.subscribe(loc => updates.push(loc), () => firstAlive);
  assert.equal(tracker.listeners.size, 1);

  // Manual point click inside Horsham (Wimmera).
  const horshamPt = projectCoords(-36.7113, 142.1998, bioregionsData.projection);
  const manualRes = tracker.setManualPoint(horshamPt.x, horshamPt.y, bioregionsData);
  assert.equal(manualRes.ok, true);
  assert.equal(manualRes.location.source, 'manual');
  assert.equal(manualRes.location.bioregionCode, 'Wim');
  assert.equal(manualRes.location.bioregionName, 'Wimmera');
  assert.equal(geoCalls, 0);
  assert.equal(updates.length, 1);

  // Persists across reload into a fresh LocationTracker instance.
  const reloaded = new LocationTracker({ storage, navigatorObj: fakeNav, windowObj: null });
  assert.equal(reloaded.getLocation()?.bioregionCode, 'Wim');
  assert.equal(reloaded.getLocation()?.source, 'manual');
  assert.ok(Math.abs(reloaded.coords.lat - -36.7113) < 1e-4);

  // Clicking outside Victoria leaves saved location untouched.
  const outsideRes = tracker.setManualPoint(5, 5, bioregionsData);
  assert.equal(outsideRes.ok, false);
  assert.equal(outsideRes.reason, 'outside-victoria');
  assert.equal(tracker.getLocation()?.bioregionCode, 'Wim');

  // Manual region dropdown selection works for small/narrow regions like Wilsons Promontory.
  const regionRes = tracker.setManualRegion('WPro', bioregionsData);
  assert.equal(regionRes.ok, true);
  assert.equal(regionRes.location.bioregionCode, 'WPro');
  assert.equal(regionRes.location.bioregionName, 'Wilsons Promontory');

  // Detached listener is pruned on next subscribe.
  firstAlive = false;
  tracker.subscribe(() => {}, () => true);
  assert.equal(tracker.listeners.size, 1);

  // Explicit GPS opt-in invokes geolocation and saves GPS location.
  const gpsRes = await tracker.requestGpsLocation(bioregionsData);
  assert.equal(geoCalls, 1);
  assert.equal(gpsRes.ok, true);
  assert.equal(gpsRes.location.source, 'gps');
  assert.equal(gpsRes.location.bioregionCode, 'GipP');

  // Explicit GPS outside Victoria returns outside-victoria without clobbering saved location.
  const outsideTracker = new LocationTracker({
    storage,
    navigatorObj: {
      geolocation: {
        getCurrentPosition(success) {
          success({ coords: { latitude: -33.8688, longitude: 151.2093 } });
        }
      }
    },
    windowObj: null
  });
  const sydneyRes = await outsideTracker.requestGpsLocation(bioregionsData);
  assert.equal(sydneyRes.ok, false);
  assert.equal(sydneyRes.reason, 'outside-victoria');
  assert.equal(outsideTracker.getLocation()?.bioregionCode, 'GipP');

  // Permission denial returns reason='denied' cleanly.
  const deniedTracker = new LocationTracker({
    storage: createMemoryStorage(),
    navigatorObj: {
      geolocation: {
        getCurrentPosition(_success, error) {
          error({ code: 1 });
        }
      }
    },
    windowObj: null
  });
  const deniedRes = await deniedTracker.requestGpsLocation(bioregionsData);
  assert.equal(deniedRes.ok, false);
  assert.equal(deniedRes.reason, 'denied');

  // Race guard: manual selection or clear while GPS is pending supersedes the stale GPS fix.
  let resolveSlowGps;
  const raceTracker = new LocationTracker({
    storage: createMemoryStorage(),
    navigatorObj: {
      geolocation: {
        getCurrentPosition(success) {
          resolveSlowGps = () => success({ coords: { latitude: -37.8136, longitude: 144.9631 } });
        }
      }
    },
    windowObj: null
  });
  const pendingGps = raceTracker.requestGpsLocation(bioregionsData);
  raceTracker.setManualRegion('VAlp', bioregionsData);
  resolveSlowGps();
  const raceResult = await pendingGps;
  assert.equal(raceResult.ok, false);
  assert.equal(raceResult.reason, 'superseded');
  assert.equal(raceTracker.getLocation()?.bioregionCode, 'VAlp');

  // Clearing removes both memory and localStorage state.
  tracker.clearLocation();
  assert.equal(tracker.getLocation(), null);
  assert.equal(tracker.coords, null);
  assert.equal(storage.getItem(LOCATION_STORAGE_KEY), null);

  // Malformed localStorage payload is safely ignored.
  storage.setItem(LOCATION_STORAGE_KEY, '{bad json');
  const corruptTracker = new LocationTracker({ storage, navigatorObj: null, windowObj: null });
  assert.equal(corruptTracker.getLocation(), null);
});

test('circle area selection finds intersecting bioregions and persists radius + multi-bioregion set', () => {
  const { projection } = bioregionsData;
  const melbournePt = projectCoords(-37.8136, 144.9631, projection);
  assert.ok(melbournePt);
  assert.ok(kmToSvgRadius(100, projection) > 50);

  // Pin only (0 km) covers just Gippsland Plain.
  const pinRegions = findRegionsInCircle(melbournePt.x, melbournePt.y, 0, bioregionsData);
  assert.deepEqual(
    pinRegions.map(r => r.code),
    ['GipP']
  );

  // 100 km radius around Melbourne covers Gippsland Plain plus neighbouring bioregions (e.g. VVP, HSF, CVU).
  const areaRegions = findRegionsInCircle(melbournePt.x, melbournePt.y, 100, bioregionsData);
  const areaCodes = areaRegions.map(r => r.code);
  assert.equal(areaCodes[0], 'GipP', 'center bioregion should appear first');
  assert.ok(areaCodes.length >= 4, `expected >= 4 bioregions within 100 km of Melbourne, got ${areaCodes.join(', ')}`);
  assert.ok(areaCodes.includes('VVP'));
  assert.ok(areaCodes.includes('HSF'));

  // Synthetic polygon-with-hole check: circle strictly inside hole does not intersect, circle touching hole boundary does.
  const outer = [0, 0, 100, 0, 100, 100, 0, 100];
  const hole = [30, 30, 70, 30, 70, 70, 30, 70];
  const holed = { code: 'H', name: 'Holed', polygons: [[outer, hole]] };
  assert.equal(circleIntersectsRegion(50, 50, 10, holed), false);
  assert.equal(circleIntersectsRegion(50, 50, 22, holed), true);

  // LocationTracker area workflow: setManualPoint -> setRadiusKm -> persist -> reload -> setManualRegion resets radius to 0.
  const storage = createMemoryStorage();
  const tracker = new LocationTracker({ storage, navigatorObj: null, windowObj: null });
  const pinRes = tracker.setManualPoint(melbournePt.x, melbournePt.y, bioregionsData);
  assert.equal(pinRes.ok, true);
  assert.equal(pinRes.location.radiusKm, 0);
  assert.deepEqual(pinRes.location.bioregionCodes, ['GipP']);

  const radiusRes = tracker.setRadiusKm(100, bioregionsData);
  assert.equal(radiusRes.ok, true);
  assert.equal(radiusRes.location.radiusKm, 100);
  assert.deepEqual(radiusRes.location.bioregionCodes, areaCodes);
  assert.match(formatLocationAreaLabel(radiusRes.location), /^100 km around Gippsland Plain \(\d+ bioregions\)$/);
  assert.equal(formatLocationShortLabel(radiusRes.location), `Gippsland Plain +${areaCodes.length - 1}`);

  // Reloading from localStorage preserves radiusKm and bioregionCodes.
  const reloaded = new LocationTracker({ storage, navigatorObj: null, windowObj: null });
  assert.equal(reloaded.getLocation()?.radiusKm, 100);
  assert.deepEqual(reloaded.getLocation()?.bioregionCodes, areaCodes);

  // Moving the pin preserves the active radiusKm.
  const horshamPt = projectCoords(-36.7113, 142.1998, projection);
  const movedRes = reloaded.setManualPoint(horshamPt.x, horshamPt.y, bioregionsData);
  assert.equal(movedRes.ok, true);
  assert.equal(movedRes.location.bioregionCode, 'Wim');
  assert.equal(movedRes.location.radiusKm, 100);
  assert.ok(movedRes.location.bioregionCodes.length > 1);

  // Choosing a single bioregion from the dropdown resets radiusKm to 0.
  const singleRes = reloaded.setManualRegion('WPro', bioregionsData);
  assert.equal(singleRes.ok, true);
  assert.equal(singleRes.location.radiusKm, 0);
  assert.deepEqual(singleRes.location.bioregionCodes, ['WPro']);

  // Legacy stored location without radiusKm/bioregionCodes upgrades cleanly.
  storage.setItem(
    LOCATION_STORAGE_KEY,
    JSON.stringify({ version: 1, source: 'manual', lat: -37.8136, lon: 144.9631, bioregionCode: 'GipP', bioregionName: 'Gippsland Plain' })
  );
  const legacyTracker = new LocationTracker({ storage, navigatorObj: null, windowObj: null });
  assert.equal(legacyTracker.getLocation()?.radiusKm, 0);
  assert.deepEqual(legacyTracker.getLocation()?.bioregionCodes, ['GipP']);
});

test('getDensityLevel maps 0 records to level 0 and positive counts to 5 absolute log buckets', () => {
  assert.equal(DENSITY_BUCKETS.length, 5);
  assert.equal(getDensityLevel(0), 0);
  assert.equal(getDensityLevel(-1), 0);
  assert.equal(getDensityLevel(null), 0);
  assert.equal(getDensityLevel(1), 1);
  assert.equal(getDensityLevel(4), 1);
  assert.equal(getDensityLevel(5), 2);
  assert.equal(getDensityLevel(19), 2);
  assert.equal(getDensityLevel(20), 3);
  assert.equal(getDensityLevel(99), 3);
  assert.equal(getDensityLevel(100), 4);
  assert.equal(getDensityLevel(499), 4);
  assert.equal(getDensityLevel(500), 5);
  assert.equal(getDensityLevel(12000), 5);
});

test('normalizeTaxonBioregions extracts ALA record counts only for recorded bioregions', () => {
  const withCounts = normalizeTaxonBioregions({
    n: ['LoM', 'Wim', 'HNF'],
    i: ['VVP'],
    c: { LoM: 367, Wim: 341, VVP: 5, GipP: 99, HNF: 0 }
  });
  assert.equal(withCounts.hasDensityData, true);
  assert.equal(withCounts.recordsByCode.get('LoM'), 367);
  assert.equal(withCounts.recordsByCode.get('Wim'), 341);
  assert.equal(withCounts.recordsByCode.get('VVP'), 5);
  assert.equal(withCounts.recordsByCode.has('GipP'), false);
  assert.equal(withCounts.recordsByCode.has('HNF'), false);

  const withoutCounts = normalizeTaxonBioregions({ n: ['LoM'] });
  assert.equal(withoutCounts.hasDensityData, false);
  assert.equal(withoutCounts.recordsByCode.size, 0);
});

test('computeBioregionNeighbors and findNeighborRegions identify bordering Victorian bioregions', () => {
  const { regions } = bioregionsData;
  const graph = computeBioregionNeighbors(regions);
  assert.equal(graph.size, 28);

  // Adjacency must be symmetric.
  for (const [code, nbrs] of graph.entries()) {
    assert.ok(nbrs.length >= 1, `${code} should have at least one neighbor`);
    for (const nbr of nbrs) {
      assert.ok(graph.get(nbr).includes(code), `adjacency must be symmetric for ${code} <-> ${nbr}`);
    }
  }

  // Spot-check well-known Victorian borders.
  assert.deepEqual(graph.get('WPro'), ['GipP']);
  assert.deepEqual(graph.get('OtR'), ['OtP', 'WaP']);
  assert.deepEqual(graph.get('LoM'), ['MuM', 'RobP', 'Wim']);
  assert.ok(graph.get('GipP').includes('HSF'));
  assert.ok(graph.get('GipP').includes('Strz'));
  assert.ok(graph.get('GipP').includes('VVP'));
  assert.ok(!graph.get('GipP').includes('OtP'), 'GipP should not jump across Port Phillip Heads to OtP');

  // findNeighborRegions excludes all home codes and returns sorted region objects.
  const neighbors = findNeighborRegions(['GipP', 'HSF'], regions);
  const nbrCodes = neighbors.map(r => r.code);
  assert.ok(!nbrCodes.includes('GipP'));
  assert.ok(!nbrCodes.includes('HSF'));
  assert.ok(nbrCodes.includes('WPro'));
  assert.ok(nbrCodes.includes('Strz'));
  assert.ok(nbrCodes.includes('VAlp'));
});

test('fetch-ala-counts helpers build valid WKT and attach counts only to recorded bioregions', () => {
  const { regions, projection } = bioregionsData;
  const wpro = regions.find(r => r.code === 'WPro');
  const wkt = regionToWkt(wpro, projection);
  assert.ok(wkt.startsWith('POLYGON((') || wkt.startsWith('MULTIPOLYGON((('));

  const facets = new Map([
    [
      'LoM',
      {
        species: new Map([['neurachne alopecuroidea', 367]]),
        taxonName: new Map([
          ['neurachne alopecuroidea', 367],
          ['lomandra leucocephala subsp. robusta', 42]
        ])
      }
    ],
    [
      'GipP',
      {
        species: new Map([['neurachne alopecuroidea', 99]]),
        taxonName: new Map([['neurachne alopecuroidea', 99]])
      }
    ]
  ]);

  assert.equal(
    lookupTaxonCount({ name: 'Neurachne alopecuroidea', rank: 'SPECIES' }, facets.get('LoM')),
    367
  );
  assert.equal(
    lookupTaxonCount({ name: 'Lomandra leucocephala subsp. robusta', rank: 'SUBSPECIES' }, facets.get('LoM')),
    42
  );

  const taxaStore = {
    'taxon-1': {
      name: 'Neurachne alopecuroidea',
      rank: 'SPECIES',
      bioregions: { n: ['LoM', 'Wim'] }
    }
  };
  const stats = attachAlaCountsToTaxa(taxaStore, facets);
  assert.equal(stats.taxaWithCounts, 1);
  assert.deepEqual(taxaStore['taxon-1'].bioregions.c, { LoM: 367 });
});

test('createBioregionMap renders zero-record regions as absent/density-0 and omits native/introduced UI', () => {
  class FakeNode {
    constructor(tag) {
      this.tagName = tag;
      this.attributes = new Map();
      this.children = [];
      this.dataset = {};
      this.className = '';
      this.hidden = false;
      this.textContent = '';
      this.isConnected = false;
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
      if (k === 'class') this.className = String(v);
    }
    getAttribute(k) {
      return this.attributes.has(k) ? this.attributes.get(k) : null;
    }
    removeAttribute(k) {
      this.attributes.delete(k);
    }
    append(...nodes) {
      for (const node of nodes) this.children.push(node);
    }
    replaceChildren(...nodes) {
      this.children = [...nodes];
    }
    addEventListener() {}
    findAll(pred, out = []) {
      if (pred(this)) out.push(this);
      for (const child of this.children) {
        if (child instanceof FakeNode) child.findAll(pred, out);
      }
      return out;
    }
  }

  const prevDocument = globalThis.document;
  globalThis.document = {
    createElement: tag => new FakeNode(tag),
    createElementNS: (_ns, tag) => new FakeNode(tag),
    createTextNode: text => ({ textContent: String(text) })
  };

  try {
    const tracker = new LocationTracker({ storage: createMemoryStorage(), navigatorObj: null, windowObj: null });

    // Taxon with ALA counts where HNF is in VicFlora (n) but has 0 ALA records, and GipP is absent.
    const card = createBioregionMap(
      bioregionsData,
      { n: ['LoM', 'HNF'], i: ['VVP'], u: ['Wim'], c: { LoM: 367, VVP: 3 } },
      { tracker }
    );
    assert.ok(card);
    assert.equal(card.dataset.mode, undefined, 'no mode dataset on map card');
    assert.equal(
      card.findAll(n => n.className.includes('bioregion-mode')).length,
      0,
      'mode toggle should be removed'
    );
    assert.equal(
      card.findAll(n => n.className.includes('bioregion-legend-status')).length,
      0,
      'native/introduced legend items should be removed'
    );
    assert.equal(card.findAll(n => n.className === 'bioregion-scale').length, 1, 'compact density scale legend rendered');
    assert.equal(
      card.findAll(n => n.className === 'bioregion-scale-bar')[0].children.length,
      6,
      'density ramp bar has 6 segments (0 plus 5 positive buckets)'
    );

    const shapes = new Map(
      card
        .findAll(n => n.className === 'bioregion-shape')
        .map(el => [el.getAttribute('data-code'), el])
    );

    // Positive-record regions shade by density level regardless of native/introduced status.
    assert.equal(shapes.get('LoM').getAttribute('data-status'), 'present');
    assert.equal(shapes.get('LoM').getAttribute('data-density'), '4');
    assert.equal(shapes.get('VVP').getAttribute('data-status'), 'present');
    assert.equal(shapes.get('VVP').getAttribute('data-density'), '1');

    // Recorded in VicFlora with 0 ALA records -> density 0 & absent (light grey, not light green).
    assert.equal(shapes.get('HNF').getAttribute('data-status'), 'absent');
    assert.equal(shapes.get('HNF').getAttribute('data-density'), '0');
    assert.equal(shapes.get('HNF').getAttribute('data-records'), '0');
    assert.match(shapes.get('HNF').children[0].textContent, /No records in ALA/);

    // Absent in VicFlora -> density 0 & absent (light grey).
    assert.equal(shapes.get('GipP').getAttribute('data-status'), 'absent');
    assert.equal(shapes.get('GipP').getAttribute('data-density'), '0');
    assert.equal(shapes.get('GipP').getAttribute('data-records'), '0');

    // No shape anywhere exposes native/introduced/uncertain in attributes or titles.
    for (const shape of shapes.values()) {
      const status = shape.getAttribute('data-status');
      assert.ok(status === 'present' || status === 'absent', `unexpected status ${status}`);
      const title = shape.children[0]?.textContent || '';
      assert.doesNotMatch(title, /\b(Native|Introduced|Uncertain)\b/i);
    }

    // Taxon without any ALA density data falls back cleanly to present/absent with no native/introduced.
    const noAlaCard = createBioregionMap(
      bioregionsData,
      { n: ['LoM'], i: ['VVP'], u: ['Wim'] },
      { tracker }
    );
    const noAlaShapes = new Map(
      noAlaCard
        .findAll(n => n.className === 'bioregion-shape')
        .map(el => [el.getAttribute('data-code'), el])
    );
    assert.equal(noAlaShapes.get('LoM').getAttribute('data-status'), 'present');
    assert.equal(noAlaShapes.get('VVP').getAttribute('data-status'), 'present');
    assert.equal(noAlaShapes.get('Wim').getAttribute('data-status'), 'present');
    assert.equal(noAlaShapes.get('GipP').getAttribute('data-status'), 'absent');
    assert.equal(noAlaShapes.get('LoM').getAttribute('data-density'), null);
    assert.match(noAlaShapes.get('VVP').children[0].textContent, /Recorded$/);
    assert.match(noAlaShapes.get('GipP').children[0].textContent, /Not recorded$/);
    assert.equal(noAlaCard.findAll(n => n.className === 'bioregion-scale').length, 0);
    assert.equal(noAlaCard.findAll(n => n.className.includes('bioregion-swatch--present')).length, 1);
  } finally {
    globalThis.document = prevDocument;
  }
});

test('generated offline manifest includes bioregions module and geometry bundle', async () => {
  const manifest = JSON.parse(
    await fs.readFile(new URL('../web/public/data/manifest.json', import.meta.url), 'utf8')
  );
  assert.ok(manifest.shell.includes('./modules/bioregions.js'));
  assert.ok(manifest.data.some(entry => entry.id === 'bioregions' && entry.path === './data/bioregions.json'));
});
