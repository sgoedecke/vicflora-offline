export const VICFLORA_TAXON_URL = 'https://vicflora.rbg.vic.gov.au/flora/taxon/';
const TAXON_URL = /\/flora\/taxon\/([0-9a-f-]{36})/i;

export function taxonIdFromUrl(url) {
  const match = url && TAXON_URL.exec(url);
  return match ? match[1] : null;
}

export function taxonUrlFromId(taxonId) {
  return taxonId ? `${VICFLORA_TAXON_URL}${taxonId}` : null;
}

// Hydrates the build-time compiled species-index.json into a Map keyed by taxon UUID.
export function loadSpeciesIndex(bundle) {
  const taxa = bundle?.taxa || bundle || {};
  const index = new Map();
  index.bioregionCodes = Array.isArray(bundle?.bioregionCodes) ? [...bundle.bioregionCodes] : [];
  for (const [id, raw] of Object.entries(taxa)) {
    if (!raw || typeof raw !== 'object') continue;
    index.set(id, {
      id,
      name: raw.name || '',
      vernacular: raw.vernacular || null,
      vernaculars: Array.isArray(raw.vernaculars) ? raw.vernaculars : [],
      rank: raw.rank || null,
      parentId: raw.parentId || null,
      children: Array.isArray(raw.children) ? raw.children : [],
      hasOwnDesc: Boolean(raw.hasOwnDesc),
      soleChildId: raw.soleChildId || null,
      toKey: raw.toKey ? String(raw.toKey) : null,
      keys: Array.isArray(raw.keys) ? raw.keys : [],
      br: Number.isInteger(raw.br) ? raw.br : 0
    });
  }
  return index;
}

// O(k) lookup using build-time compiled parent/child links instead of scanning all taxa.
export function findInfraspecificTaxa(index, taxonId) {
  const entry = index.get(taxonId);
  if (!entry?.children?.length) return [];
  const matches = [];
  for (const childId of entry.children) {
    const child = index.get(childId);
    if (child) matches.push(child);
  }
  return matches;
}

function extractGenusWord(name) {
  return String(name || '')
    .trim()
    .replace(/^×\s*/, '')
    .split(/\s+/)[0]
    .toLowerCase();
}

// Finds all SPECIES entries belonging to a genus (matched by exact genus word),
// optionally filtered to one or more bioregion codes (keeping unmapped species with br === 0).
export function findGenusSpecies(index, genusEntryOrName, { bioregionCode = null, bioregionCodes = null } = {}) {
  if (!index || typeof index.values !== 'function') return [];
  const rawName =
    typeof genusEntryOrName === 'string'
      ? genusEntryOrName
      : genusEntryOrName?.rank === 'GENUS'
        ? genusEntryOrName.name
        : '';
  const genusWord = extractGenusWord(rawName);
  if (!genusWord) return [];

  let filterBit = 0;
  const codes = Array.isArray(bioregionCodes)
    ? bioregionCodes
    : bioregionCode
      ? [bioregionCode]
      : [];
  if (codes.length && Array.isArray(index.bioregionCodes)) {
    for (const code of codes) {
      const idx = index.bioregionCodes.indexOf(String(code));
      if (idx >= 0) filterBit |= 1 << idx;
    }
  }

  const matches = [];
  for (const entry of index.values()) {
    if (entry.rank !== 'SPECIES' || !entry.name) continue;
    if (extractGenusWord(entry.name) !== genusWord) continue;
    if (filterBit && entry.br && (entry.br & filterBit) === 0) continue;
    matches.push(entry);
  }
  matches.sort((a, b) => a.name.localeCompare(b.name));
  return matches;
}

export const CLASSIFICATION_RANKS = [
  { key: 'kingdom', label: 'Kingdom' },
  { key: 'phylum', label: 'Phylum' },
  { key: 'class', label: 'Class' },
  { key: 'order', label: 'Order' },
  { key: 'family', label: 'Family' }
];

export function resolveTaxonClassification(taxon, classifications = []) {
  if (!taxon) return [];
  const raw =
    taxon.classification ||
    (Number.isInteger(taxon.cls) && Array.isArray(classifications) ? classifications[taxon.cls] : null);
  if (!raw || typeof raw !== 'object') return [];
  const items = [];
  for (const { key, label } of CLASSIFICATION_RANKS) {
    const value = raw[key];
    if (!value) continue;
    if (typeof value === 'string') {
      const name = value.trim();
      if (name) items.push({ key, label, name, id: null });
    } else if (typeof value === 'object' && typeof value.name === 'string') {
      const name = value.name.trim();
      if (name) items.push({ key, label, name, id: value.id || null });
    }
  }
  return items;
}

const DEGREE_LABELS = {
  naturalised: 'naturalised',
  adventive: 'adventive',
  casual: 'casual',
  cultivated: 'cultivated',
  colonising: 'colonising',
  invasive: 'invasive',
  widespread_invasive: 'widespread invasive'
};

export function formatEstablishmentNote(est) {
  if (!est || typeof est !== 'string') return '';
  const parts = est.split(':');
  const means = parts[0];
  if (means === 'native' || means === 'native_reintroduced') {
    const isEndemic = parts.includes('endemic');
    const hasIntro = parts.includes('introduced');
    const isReintroduced = means === 'native_reintroduced';
    let base = isEndemic ? 'Native and endemic to Victoria' : 'Native to Victoria';
    const qualifiers = [];
    if (isReintroduced) qualifiers.push('reintroduced');
    if (hasIntro) qualifiers.push('also naturalised in some areas');
    if (qualifiers.length) base += ` (${qualifiers.join('; ')})`;
    return `${base}.`;
  }
  if (means === 'introduced') {
    const degreeLabel = DEGREE_LABELS[parts[1]];
    return degreeLabel
      ? `Introduced (${degreeLabel}) in Victoria.`
      : 'Introduced in Victoria.';
  }
  if (means === 'uncertain') {
    return 'Origin in Victoria uncertain.';
  }
  return '';
}

export function hasOwnDescription(taxon) {
  return Boolean(taxon?.html && /class="description"/.test(taxon.html));
}

// O(1) resolution using build-time precomputed soleChildId.
export function findSoleInfraspecificProfile(index, taxonId, descriptions = {}) {
  const entry = index.get(taxonId);
  const childId = entry?.soleChildId;
  if (!childId) return null;
  const child = index.get(childId);
  const childTaxon = descriptions[childId];
  if (!child || !childTaxon?.html) return null;
  return { entry: child, taxon: childTaxon };
}

function normalizeSearchText(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[-/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function searchTaxa(index, query, limit = 30) {
  const q = query.trim().toLowerCase().replace(/\b(?:ssp\.?|subspecies)\b/g, 'subsp.');
  const qNorm = normalizeSearchText(q);
  if (q.length < 2) return [];
  const scored = [];
  for (const entry of index.values()) {
    const name = entry.name.toLowerCase();
    const commonNames = [entry.vernacular, ...(entry.vernaculars || [])]
      .filter(Boolean)
      .map(normalizeSearchText);
    let score = -1;
    if (name.startsWith(q)) score = 0;
    else if (commonNames.some(v => v.startsWith(qNorm))) score = 1;
    else if (name.includes(q)) score = 2;
    else if (commonNames.some(v => v.includes(qNorm))) score = 3;
    if (score >= 0) scored.push({ entry, score });
  }
  scored.sort((a, b) => a.score - b.score || a.entry.name.localeCompare(b.entry.name));
  return scored.slice(0, limit).map(({ entry }) => entry);
}
