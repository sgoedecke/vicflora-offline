#!/usr/bin/env node

// Fetches per-bioregion occurrence counts from the Atlas of Living Australia (ALA)
// biocache API using Victoria's 28 bioregion polygons and backfills them into
// vicflora-data/taxon-descriptions.json under taxon.bioregions.c = { Code: count }.
//
// Only bioregions already recorded for a taxon in VicFlora (n / i / u) receive counts,
// keeping VicFlora authoritative for presence/establishment while adding ALA record
// density for shading the distribution map.
//
// Usage:
//   node scripts/fetch-ala-counts.js

const fs = require('fs').promises;
const path = require('path');

const ALA_QID_ENDPOINT = 'https://biocache-ws.ala.org.au/ws/qid';
const ALA_FACETS_ENDPOINT = 'https://biocache-ws.ala.org.au/ws/occurrences/facets';
const REQUEST_DELAY_MS = 250;
const INFRASPECIFIC_RANKS = new Set(['SUBSPECIES', 'VARIETY', 'FORM']);

const root = path.resolve(__dirname, '..');
const bioregionsPath = path.join(root, 'vicflora-data', 'bioregions.json');
const descriptionsPath = path.join(root, 'vicflora-data', 'taxon-descriptions.json');

function unprojectPoint(x, y, projection) {
  const { minLon, maxLat, cosLat, scale, pad } = projection;
  const lon = (x - pad) / (cosLat * scale) + minLon;
  const lat = maxLat - (y - pad) / scale;
  return [lon, lat];
}

function ringToWktCoords(flat, projection) {
  const pts = [];
  for (let i = 0; i < flat.length; i += 2) {
    const [lon, lat] = unprojectPoint(flat[i], flat[i + 1], projection);
    pts.push(`${lon.toFixed(4)} ${lat.toFixed(4)}`);
  }
  if (pts.length >= 3 && pts[0] !== pts[pts.length - 1]) {
    pts.push(pts[0]);
  }
  return `(${pts.join(',')})`;
}

function regionToWkt(region, projection, { includeHoles = true } = {}) {
  const polys = [];
  for (const poly of region.polygons || []) {
    if (!poly?.length || poly[0].length < 6) continue;
    const rings = includeHoles ? poly : [poly[0]];
    const wktRings = rings.filter(r => r.length >= 6).map(r => ringToWktCoords(r, projection));
    if (wktRings.length) polys.push(`(${wktRings.join(',')})`);
  }
  if (!polys.length) return null;
  return polys.length === 1 ? `POLYGON${polys[0]}` : `MULTIPOLYGON(${polys.join(',')})`;
}

async function fetchWithRetry(url, options, label) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(url, {
        ...options,
        headers: {
          'User-Agent': 'vicflora-offline',
          ...(options?.headers || {})
        }
      });
      if (!response.ok) {
        const body = await response.text().catch(() => '');
        throw new Error(`HTTP ${response.status}${body ? `: ${body.slice(0, 160)}` : ''}`);
      }
      return response;
    } catch (error) {
      if (attempt >= 3) throw error;
      console.warn(`Retrying ${label} (${attempt}/3): ${error.message}`);
      await new Promise(resolve => setTimeout(resolve, 1500 * attempt));
    }
  }
}

async function createAlaQid(wkt, code) {
  const response = await fetchWithRetry(
    ALA_QID_ENDPOINT,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ q: 'kingdom:Plantae', wkt })
    },
    `ALA qid (${code})`
  );
  const qid = (await response.text()).trim();
  if (!qid) throw new Error(`Empty qid returned for ${code}`);
  return qid;
}

async function fetchBioregionFacets(region, projection) {
  let qid;
  try {
    const wkt = regionToWkt(region, projection, { includeHoles: true });
    qid = await createAlaQid(wkt, region.code);
  } catch (err) {
    console.warn(`WKT with holes failed for ${region.code} (${err.message}); retrying outer rings only.`);
    const wkt = regionToWkt(region, projection, { includeHoles: false });
    qid = await createAlaQid(wkt, region.code);
  }

  const params = new URLSearchParams({
    q: `qid:${qid}`,
    qualityProfile: 'ALA',
    facets: 'species,taxon_name',
    flimit: '20000'
  });
  const response = await fetchWithRetry(
    `${ALA_FACETS_ENDPOINT}?${params.toString()}`,
    { method: 'GET' },
    `ALA facets (${region.code})`
  );
  const data = await response.json();
  const species = new Map();
  const taxonName = new Map();

  for (const facet of data || []) {
    const target =
      facet.fieldName === 'species'
        ? species
        : facet.fieldName === 'taxon_name'
          ? taxonName
          : null;
    if (!target) continue;
    for (const row of facet.fieldResult || []) {
      const label = typeof row?.label === 'string' ? row.label.trim().toLowerCase() : '';
      const count = Number(row?.count);
      if (label && Number.isInteger(count) && count > 0) {
        target.set(label, count);
      }
    }
  }

  return { species, taxonName };
}

function normalizeTaxonLookupName(name) {
  return String(name || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function lookupTaxonCount(taxon, regionFacets) {
  if (!taxon?.name || !regionFacets) return 0;
  const key = normalizeTaxonLookupName(taxon.name);
  if (!key) return 0;
  const isInfra = INFRASPECIFIC_RANKS.has(taxon.rank) || /\b(?:subsp\.|var\.|f\.)\b/.test(key);
  if (isInfra) {
    return regionFacets.taxonName.get(key) || 0;
  }
  return regionFacets.species.get(key) || regionFacets.taxonName.get(key) || 0;
}

function attachAlaCountsToTaxa(taxaStore, facetsByCode) {
  let taxaWithBioregions = 0;
  let taxaWithCounts = 0;
  let pairsTotal = 0;
  let pairsWithCounts = 0;
  const allCounts = [];

  for (const taxon of Object.values(taxaStore || {})) {
    const bio = taxon?.bioregions;
    if (!bio || typeof bio !== 'object') continue;
    taxaWithBioregions += 1;

    const recordedCodes = new Set([
      ...(Array.isArray(bio.n) ? bio.n : []),
      ...(Array.isArray(bio.i) ? bio.i : []),
      ...(Array.isArray(bio.u) ? bio.u : [])
    ]);
    pairsTotal += recordedCodes.size;

    const counts = {};
    const sortedCodes = [...recordedCodes].sort();
    for (const code of sortedCodes) {
      const count = lookupTaxonCount(taxon, facetsByCode.get(code));
      if (count > 0) {
        counts[code] = count;
        pairsWithCounts += 1;
        allCounts.push(count);
      }
    }

    if (Object.keys(counts).length) {
      bio.c = counts;
      taxaWithCounts += 1;
    } else {
      delete bio.c;
    }
  }

  allCounts.sort((a, b) => a - b);
  const quantile = p => (allCounts.length ? allCounts[Math.min(allCounts.length - 1, Math.floor(allCounts.length * p))] : 0);

  return {
    taxaWithBioregions,
    taxaWithCounts,
    pairsTotal,
    pairsWithCounts,
    quantiles: {
      p25: quantile(0.25),
      p50: quantile(0.5),
      p75: quantile(0.75),
      p90: quantile(0.9),
      p95: quantile(0.95),
      p99: quantile(0.99),
      max: allCounts[allCounts.length - 1] || 0
    }
  };
}

async function main() {
  const bioregionsData = JSON.parse(await fs.readFile(bioregionsPath, 'utf8'));
  const store = JSON.parse(await fs.readFile(descriptionsPath, 'utf8'));

  const regions = bioregionsData.regions || [];
  const projection = bioregionsData.projection;
  console.log(`Fetching ALA Plantae occurrence facets for ${regions.length} Victorian bioregions...`);

  const facetsByCode = new Map();
  for (let i = 0; i < regions.length; i += 1) {
    const region = regions[i];
    const facets = await fetchBioregionFacets(region, projection);
    facetsByCode.set(region.code, facets);
    console.log(
      `[${i + 1}/${regions.length}] ${region.code} (${region.name}): ${facets.species.size} species, ${facets.taxonName.size} taxon_name entries`
    );
    if (i + 1 < regions.length) {
      await new Promise(resolve => setTimeout(resolve, REQUEST_DELAY_MS));
    }
  }

  const stats = attachAlaCountsToTaxa(store.taxa, facetsByCode);
  store.alaCountsGeneratedAt = new Date().toISOString();
  await fs.writeFile(descriptionsPath, JSON.stringify(store));

  console.log('\nALA occurrence count summary:');
  console.log(
    `  Taxa with bioregions: ${stats.taxaWithCounts}/${stats.taxaWithBioregions} matched (${((stats.taxaWithCounts / Math.max(1, stats.taxaWithBioregions)) * 100).toFixed(1)}%)`
  );
  console.log(
    `  Taxon-bioregion pairs with counts: ${stats.pairsWithCounts}/${stats.pairsTotal} (${((stats.pairsWithCounts / Math.max(1, stats.pairsTotal)) * 100).toFixed(1)}%)`
  );
  console.log('  Count quantiles:', stats.quantiles);
}

if (require.main === module) {
  main().catch(error => {
    console.error('Error fetching ALA counts:', error.message);
    process.exit(1);
  });
}

module.exports = {
  regionToWkt,
  lookupTaxonCount,
  attachAlaCountsToTaxa
};
