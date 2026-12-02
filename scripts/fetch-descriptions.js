#!/usr/bin/env node

// Fetches VicFlora taxon profiles (description, distribution/habitat, notes),
// bioregions, and higher classification (kingdom/phylum/class/order/family) for
// every taxon linked from the scraped KeyBase keys, multi-access keys, accepted
// species children of genera, accepted infraspecific children of species, and
// accepted taxa cross-referenced inside descriptions, storing sanitized HTML in
// vicflora-data/taxon-descriptions.json. Already-fetched taxa are skipped.
//
// Usage:
//   node scripts/fetch-descriptions.js                          # all taxa
//   node scripts/fetch-descriptions.js --key 2168               # only taxa in the given key(s)
//   node scripts/fetch-descriptions.js --limit 100              # stop after N new taxa
//   node scripts/fetch-descriptions.js --backfill-classification # backfill missing classifications
//   node scripts/fetch-descriptions.js --refresh-classification  # re-fetch all classifications
//   node scripts/fetch-descriptions.js --backfill-establishment  # backfill missing establishment status
//   node scripts/fetch-descriptions.js --refresh-establishment   # re-fetch all establishment statuses

const fs = require('fs').promises;
const path = require('path');

const { summarizeTaxonBioregions } = require('./fetch-bioregions');

const ENDPOINT = 'https://vicflora.rbg.vic.gov.au/graphql';
const BATCH_SIZE = 50;
const CHILDREN_BATCH_SIZE = 100;
const CLASSIFICATION_BATCH_SIZE = 100;
const REQUEST_DELAY_MS = 500;
const CLASSIFICATION_DELAY_MS = 250;
const TAXON_URL = /\/flora\/taxon\/([0-9a-f-]{36})/i;
const SPECIES_RANKS = new Set(['SPECIES']);
const INFRASPECIFIC_RANKS = new Set(['SUBSPECIES', 'VARIETY', 'FORM']);
const CLASSIFICATION_RANK_MAP = [
  ['KINGDOM', 'kingdom'],
  ['PHYLUM', 'phylum'],
  ['CLASS', 'class'],
  ['ORDER', 'order'],
  ['FAMILY', 'family']
];

const root = path.resolve(__dirname, '..');
const outPath = path.join(root, 'vicflora-data', 'taxon-descriptions.json');

function parseArgs(argv) {
  const args = {
    keys: [],
    limit: Infinity,
    backfillClassification: false,
    refreshClassification: false,
    backfillEstablishment: false,
    refreshEstablishment: false
  };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--key') args.keys.push(String(argv[++i]));
    else if (argv[i] === '--limit') args.limit = Number(argv[++i]);
    else if (argv[i] === '--backfill-classification') args.backfillClassification = true;
    else if (argv[i] === '--refresh-classification') args.refreshClassification = true;
    else if (argv[i] === '--backfill-establishment') args.backfillEstablishment = true;
    else if (argv[i] === '--refresh-establishment') args.refreshEstablishment = true;
  }
  return args;
}

function summarizeEstablishment(taxon) {
  if (!taxon || typeof taxon !== 'object') return null;
  const means = taxon.establishmentMeans;
  const degree = taxon.degreeOfEstablishment;
  const endemic = taxon.endemic === true;
  const hasIntroduced = taxon.hasIntroducedOccurrences === true;

  if (means === 'NATIVE' || means === 'NATIVE_REINTRODUCED') {
    const parts = [means === 'NATIVE_REINTRODUCED' ? 'native_reintroduced' : 'native'];
    if (endemic) parts.push('endemic');
    if (hasIntroduced) parts.push('introduced');
    return parts.join(':');
  }
  if (means === 'INTRODUCED') {
    const cleanDegree =
      typeof degree === 'string' && degree && degree !== 'NATIVE' && degree !== 'UNCERTAIN'
        ? degree.toLowerCase()
        : '';
    return cleanDegree ? `introduced:${cleanDegree}` : 'introduced';
  }
  if (means === 'UNCERTAIN') {
    return 'uncertain';
  }
  return null;
}

function summarizeClassification(higherClassification) {
  if (!Array.isArray(higherClassification) || !higherClassification.length) return null;
  const byRank = new Map();
  for (const item of higherClassification) {
    const rank = item?.taxonRank;
    const name = item?.taxonName?.fullName?.trim();
    if (!rank || !name || byRank.has(rank)) continue;
    byRank.set(rank, item.id ? { name, id: item.id } : { name });
  }
  const out = {};
  for (const [rank, key] of CLASSIFICATION_RANK_MAP) {
    if (byRank.has(rank)) out[key] = byRank.get(rank);
  }
  return Object.keys(out).length ? out : null;
}

function classificationKey(classification) {
  return CLASSIFICATION_RANK_MAP.map(([, key]) => {
    const item = classification?.[key];
    return item ? `${item.name}|${item.id || ''}` : '';
  }).join('\x1f');
}

function createClassificationInterner(store) {
  if (!Array.isArray(store.classifications)) store.classifications = [];
  const indexByKey = new Map();
  store.classifications.forEach((entry, idx) => {
    indexByKey.set(classificationKey(entry), idx);
  });
  return classification => {
    if (!classification) return null;
    const key = classificationKey(classification);
    if (indexByKey.has(key)) return indexByKey.get(key);
    const idx = store.classifications.length;
    store.classifications.push(classification);
    indexByKey.set(key, idx);
    return idx;
  };
}

function taxonIdFromUrl(url) {
  const match = typeof url === 'string' && TAXON_URL.exec(url);
  return match ? match[1] : null;
}

async function collectTaxa(keyFilter) {
  const dir = path.join(root, 'keybase-data');
  const files = (await fs.readdir(dir)).filter(name => /^\d+\.json$/.test(name));
  const taxa = new Map();
  for (const file of files) {
    const id = file.replace(/\.json$/, '');
    if (keyFilter.length && !keyFilter.includes(id)) continue;
    const raw = JSON.parse(await fs.readFile(path.join(dir, file), 'utf8'));
    const key = raw.keybase || raw;
    const scopeId = taxonIdFromUrl(key.taxonomic_scope?.url);
    if (scopeId && !taxa.has(scopeId)) {
      taxa.set(scopeId, key.taxonomic_scope.item_name || null);
    }
    for (const item of key.items || []) {
      const itemId = taxonIdFromUrl(item?.url);
      if (itemId && !taxa.has(itemId)) taxa.set(itemId, item.item_name);
    }
  }

  if (!keyFilter.length) {
    const multiDir = path.join(root, 'vicflora-data');
    const multiFiles = (await fs.readdir(multiDir)).filter(
      name => name.startsWith('key-') && name.endsWith('-complete.json')
    );
    for (const file of multiFiles) {
      const key = JSON.parse(await fs.readFile(path.join(multiDir, file), 'utf8'));
      for (const entity of key.entities || []) {
        const profileEntry = entity.text?.find(
          item => typeof item?.path === 'string' && item.path.includes('/flora/taxon/')
        );
        const entityId = taxonIdFromUrl(entity.url || profileEntry?.path);
        if (entityId && !taxa.has(entityId)) taxa.set(entityId, entity.name || null);
      }
    }
  }

  return taxa;
}

function collectLinkedTaxonIds(taxaStore) {
  const ids = new Set();
  for (const entry of Object.values(taxaStore)) {
    if (!entry?.html) continue;
    for (const match of entry.html.matchAll(/data-taxon="([0-9a-f-]{36})"/gi)) {
      ids.add(match[1]);
    }
  }
  return ids;
}

const ALLOWED_TAGS = new Set(['p', 'div', 'span', 'em', 'i', 'strong', 'b', 'br', 'sup', 'sub', 'ul', 'ol', 'li', 'a']);
const ALLOWED_ATTRS = new Set(['class', 'title']);

// Keep a small whitelist of formatting tags. Links to other taxa become
// data-taxon attributes so the app can open them offline.
function sanitizeProfile(html) {
  return html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<\/?([a-z0-9]+)([^>]*)>/gi, (tag, name, attrs) => {
      const lower = name.toLowerCase();
      if (!ALLOWED_TAGS.has(lower)) return '';
      if (tag.startsWith('</')) return `</${lower}>`;
      const kept = [];
      for (const [, attr, value] of attrs.matchAll(/([a-z-]+)\s*=\s*"([^"]*)"/gi)) {
        const attrName = attr.toLowerCase();
        if (ALLOWED_ATTRS.has(attrName)) kept.push(`${attrName}="${value}"`);
        if (lower === 'a' && attrName === 'href') {
          const match = TAXON_URL.exec(value);
          if (match) kept.push(`data-taxon="${match[1]}"`);
        }
      }
      return `<${lower}${kept.length ? ` ${kept.join(' ')}` : ''}>`;
    })
    .replace(/\s{2,}/g, ' ')
    .trim();
}

async function queryGraphQL(query) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'vicflora-offline' },
        body: JSON.stringify({ query })
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = await response.json();
      return body.data || {};
    } catch (error) {
      if (attempt >= 3) throw error;
      console.warn(`Retrying batch (${attempt}/3): ${error.message}`);
      await new Promise(resolve => setTimeout(resolve, 2000 * attempt));
    }
  }
}

async function fetchBatch(ids) {
  const fields = ids
    .map(
      (id, index) => `t${index}: taxonConcept(id: "${id}") {
        id
        taxonRank
        taxonomicStatus
        parent { id }
        taxonName { fullName }
        preferredVernacularName { name }
        vernacularNames { name isPreferred }
        currentProfile { profile }
        establishmentMeans
        degreeOfEstablishment
        endemic
        hasIntroducedOccurrences
        bioregions { bioregionCode occurrenceStatus establishmentMeans }
        higherClassification { id taxonRank taxonName { fullName } }
      }`
    )
    .join('\n');

  const data = await queryGraphQL(`{ ${fields} }`);
  return ids.map((_, index) => data[`t${index}`] || null);
}

async function fetchAcceptedChildren(parentIds, allowedRanks = INFRASPECIFIC_RANKS, label = 'accepted infraspecific taxa') {
  const children = new Map();
  for (let i = 0; i < parentIds.length; i += CHILDREN_BATCH_SIZE) {
    const batch = parentIds.slice(i, i + CHILDREN_BATCH_SIZE);
    const fields = batch
      .map(
        (id, index) => `t${index}: taxonConcept(id: "${id}") {
          children {
            id
            taxonRank
            taxonomicStatus
            taxonName { fullName }
          }
        }`
      )
      .join('\n');
    const data = await queryGraphQL(`{ ${fields} }`);
    for (const parent of Object.values(data)) {
      for (const child of parent?.children || []) {
        if (child?.id && child.taxonomicStatus === 'ACCEPTED' && allowedRanks.has(child.taxonRank)) {
          children.set(child.id, child.taxonName?.fullName || null);
        }
      }
    }
    if ((i + CHILDREN_BATCH_SIZE) % 1000 === 0 || i + CHILDREN_BATCH_SIZE >= parentIds.length) {
      console.log(`Checked children for ${Math.min(i + CHILDREN_BATCH_SIZE, parentIds.length)}/${parentIds.length} parents (${children.size} ${label} found)`);
    }
    await new Promise(resolve => setTimeout(resolve, REQUEST_DELAY_MS));
  }
  return children;
}

async function fetchParentSpecies(infraspecificIds) {
  const parents = new Map();
  for (let i = 0; i < infraspecificIds.length; i += CHILDREN_BATCH_SIZE) {
    const batch = infraspecificIds.slice(i, i + CHILDREN_BATCH_SIZE);
    const fields = batch
      .map(
        (id, index) => `t${index}: taxonConcept(id: "${id}") {
          parent {
            id
            taxonRank
            taxonomicStatus
            taxonName { fullName }
          }
        }`
      )
      .join('\n');
    const data = await queryGraphQL(`{ ${fields} }`);
    for (const row of Object.values(data)) {
      const parent = row?.parent;
      if (parent?.id && parent.taxonomicStatus === 'ACCEPTED') {
        parents.set(parent.id, parent.taxonName?.fullName || null);
      }
    }
    await new Promise(resolve => setTimeout(resolve, REQUEST_DELAY_MS));
  }
  return parents;
}

async function fetchAndStore(store, ids, fallbackNames, { acceptedOnly = false } = {}) {
  const internClassification = createClassificationInterner(store);
  let stored = 0;
  for (let i = 0; i < ids.length; i += BATCH_SIZE) {
    const batch = ids.slice(i, i + BATCH_SIZE);
    const results = await fetchBatch(batch);
    batch.forEach((id, index) => {
      const taxon = results[index];
      if (acceptedOnly && (!taxon || taxon.taxonomicStatus !== 'ACCEPTED')) return;
      const profile = taxon?.currentProfile?.profile;
      const bioregions = summarizeTaxonBioregions(taxon?.bioregions);
      const cls = internClassification(summarizeClassification(taxon?.higherClassification));
      const est = summarizeEstablishment(taxon);
      const preferredVernacular = taxon?.preferredVernacularName?.name?.trim() || null;
      const seenVern = new Set(preferredVernacular ? [preferredVernacular.toLowerCase()] : []);
      const alternateVernaculars = [];
      for (const v of taxon?.vernacularNames || []) {
        const name = v?.name?.trim();
        if (!name) continue;
        const lower = name.toLowerCase();
        if (seenVern.has(lower)) continue;
        seenVern.add(lower);
        alternateVernaculars.push(name);
      }
      store.taxa[id] = {
        name: taxon?.taxonName?.fullName || fallbackNames.get(id) || null,
        rank: taxon?.taxonRank || null,
        parentId: taxon?.parent?.id || null,
        vernacular: preferredVernacular,
        ...(alternateVernaculars.length ? { vernaculars: alternateVernaculars } : {}),
        html: profile ? sanitizeProfile(profile) : null,
        bioregions,
        est,
        cls
      };
      stored += 1;
    });
    store.generatedAt = new Date().toISOString();
    await fs.writeFile(outPath, JSON.stringify(store));
    console.log(`Fetched ${Math.min(i + BATCH_SIZE, ids.length)}/${ids.length} (${stored} stored)`);
    await new Promise(resolve => setTimeout(resolve, REQUEST_DELAY_MS));
  }
  return stored;
}

async function backfillTaxonClassifications(store, { refresh = false } = {}) {
  if (refresh) store.classifications = [];
  const internClassification = createClassificationInterner(store);
  const allIds = Object.keys(store.taxa || {});
  const todo = refresh
    ? allIds
    : allIds.filter(id => !Object.prototype.hasOwnProperty.call(store.taxa[id], 'cls'));

  console.log(`${allIds.length} taxa in descriptions, ${todo.length} to fetch classification for.`);
  if (!todo.length) return;

  let withClassification = 0;
  for (let i = 0; i < todo.length; i += CLASSIFICATION_BATCH_SIZE) {
    const batch = todo.slice(i, i + CLASSIFICATION_BATCH_SIZE);
    const fields = batch
      .map(
        (id, index) =>
          `t${index}: taxonConcept(id: "${id}") { higherClassification { id taxonRank taxonName { fullName } } }`
      )
      .join('\n');

    const data = await queryGraphQL(`{ ${fields} }`);
    batch.forEach((id, index) => {
      const taxon = data[`t${index}`];
      const cls = internClassification(summarizeClassification(taxon?.higherClassification));
      store.taxa[id].cls = cls;
      if (cls !== null) withClassification += 1;
    });

    if ((i + CLASSIFICATION_BATCH_SIZE) % 1000 === 0 || i + CLASSIFICATION_BATCH_SIZE >= todo.length) {
      store.generatedAt = new Date().toISOString();
      await fs.writeFile(outPath, JSON.stringify(store));
      console.log(
        `Fetched classification for ${Math.min(i + CLASSIFICATION_BATCH_SIZE, todo.length)}/${todo.length} (${withClassification} with data, ${store.classifications.length} unique)`
      );
    }
    await new Promise(resolve => setTimeout(resolve, CLASSIFICATION_DELAY_MS));
  }
}

async function backfillTaxonEstablishment(store, { refresh = false } = {}) {
  const allIds = Object.keys(store.taxa || {});
  const todo = refresh
    ? allIds
    : allIds.filter(id => !Object.prototype.hasOwnProperty.call(store.taxa[id], 'est'));

  console.log(`${allIds.length} taxa in descriptions, ${todo.length} to fetch establishment status for.`);
  if (!todo.length) return;

  let withEst = 0;
  for (let i = 0; i < todo.length; i += CLASSIFICATION_BATCH_SIZE) {
    const batch = todo.slice(i, i + CLASSIFICATION_BATCH_SIZE);
    const fields = batch
      .map(
        (id, index) =>
          `t${index}: taxonConcept(id: "${id}") { establishmentMeans degreeOfEstablishment endemic hasIntroducedOccurrences }`
      )
      .join('\n');

    const data = await queryGraphQL(`{ ${fields} }`);
    batch.forEach((id, index) => {
      const est = summarizeEstablishment(data[`t${index}`]);
      store.taxa[id].est = est;
      if (est !== null) withEst += 1;
    });

    if ((i + CLASSIFICATION_BATCH_SIZE) % 1000 === 0 || i + CLASSIFICATION_BATCH_SIZE >= todo.length) {
      store.generatedAt = new Date().toISOString();
      await fs.writeFile(outPath, JSON.stringify(store));
      console.log(
        `Fetched establishment for ${Math.min(i + CLASSIFICATION_BATCH_SIZE, todo.length)}/${todo.length} (${withEst} with data)`
      );
    }
    await new Promise(resolve => setTimeout(resolve, CLASSIFICATION_DELAY_MS));
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  let store = { taxa: {} };
  try {
    store = JSON.parse(await fs.readFile(outPath, 'utf8'));
  } catch {
    // First run.
  }

  if (args.backfillClassification || args.refreshClassification) {
    await backfillTaxonClassifications(store, { refresh: args.refreshClassification });
    return;
  }

  if (args.backfillEstablishment || args.refreshEstablishment) {
    await backfillTaxonEstablishment(store, { refresh: args.refreshEstablishment });
    return;
  }

  // 1. Direct key taxa (dichotomous items & scopes + multi-access entities).
  const taxa = await collectTaxa(args.keys);
  const directTodo = [...taxa.keys()].filter(id => !(id in store.taxa)).slice(0, args.limit);
  console.log(`${taxa.size} key taxa referenced, ${directTodo.length} to fetch.`);
  if (directTodo.length) {
    await fetchAndStore(store, directTodo, taxa);
  }

  if (args.keys.length || Number.isFinite(args.limit)) return;

  // 2. Accepted species children of all bundled genera (covers single-species
  //    genera with no species key and species omitted from keys).
  const genusIds = Object.entries(store.taxa)
    .filter(([, entry]) => entry?.rank === 'GENUS')
    .map(([id]) => id);
  const genusSpecies = await fetchAcceptedChildren(genusIds, SPECIES_RANKS, 'accepted species');
  const genusSpeciesTodo = [...genusSpecies.keys()].filter(id => !(id in store.taxa));
  console.log(`${genusSpeciesTodo.length} missing accepted species under genera to fetch.`);
  if (genusSpeciesTodo.length) {
    await fetchAndStore(store, genusSpeciesTodo, genusSpecies);
  }

  // 3. Accepted infraspecific children (subspecies/varieties/forms) of all species.
  const speciesIds = Object.entries(store.taxa)
    .filter(([, entry]) => entry?.rank === 'SPECIES')
    .map(([id]) => id);
  const children = await fetchAcceptedChildren(speciesIds, INFRASPECIFIC_RANKS, 'accepted infraspecific taxa');
  const childTodo = [...children.keys()].filter(id => !(id in store.taxa));
  console.log(`${childTodo.length} missing accepted infraspecific children to fetch.`);
  if (childTodo.length) {
    await fetchAndStore(store, childTodo, children);
  }

  // 4. Accepted parent species of infraspecific taxa (for profiles whose parent wasn't in a key).
  const infraspecificIds = Object.entries(store.taxa)
    .filter(([, entry]) => INFRASPECIFIC_RANKS.has(entry?.rank))
    .map(([id]) => id);
  const parents = await fetchParentSpecies(infraspecificIds);
  const parentTodo = [...parents.keys()].filter(id => !(id in store.taxa));
  console.log(`${parentTodo.length} missing accepted parent species to fetch.`);
  if (parentTodo.length) {
    await fetchAndStore(store, parentTodo, parents);
  }

  // 5. Accepted taxa cross-referenced via data-taxon links inside bundled descriptions.
  const linkedIds = [...collectLinkedTaxonIds(store.taxa)].filter(id => !(id in store.taxa));
  console.log(`${linkedIds.length} unbundled data-taxon link targets to check (keeping ACCEPTED only).`);
  if (linkedIds.length) {
    await fetchAndStore(store, linkedIds, new Map(), { acceptedOnly: true });
  }

  // 6. Backfill higher classification and establishment status for any previously fetched taxa.
  await backfillTaxonClassifications(store);
  await backfillTaxonEstablishment(store);
}

if (require.main === module) {
  main().catch(error => {
    console.error('Error fetching descriptions:', error.message);
    process.exit(1);
  });
}

module.exports = { sanitizeProfile, summarizeClassification, summarizeEstablishment };
