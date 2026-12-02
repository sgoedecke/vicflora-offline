import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { Glossary } from '../web/public/modules/glossary.js';
import {
  VICFLORA_TAXON_URL,
  findGenusSpecies,
  findInfraspecificTaxa,
  findSoleInfraspecificProfile,
  formatEstablishmentNote,
  hasOwnDescription,
  loadSpeciesIndex,
  resolveTaxonClassification,
  searchTaxa,
  taxonUrlFromId
} from '../web/public/modules/species.js';

const require = createRequire(import.meta.url);
const {
  buildSpeciesIndexAndDescriptions,
  compileDichotomousKey,
  normalizeMultiKeyTitle,
  stripInaccessibleFigureRefs
} = require('../scripts/build-web-data.js');
const { summarizeClassification, summarizeEstablishment } = require('../scripts/fetch-descriptions.js');

const glossary = new Glossary([
  { name: 'lobe', definition: '<p>a part of an organ.</p>', related: [] },
  { name: 'bulblet', definition: '<p>a small bulb.</p>', related: [] },
  { name: 'bulbel', definition: null, related: [['isVariationOf', 'bulblet']] },
  { name: 'flower', definition: '<p>reproductive structure.</p>', related: [] },
  { name: 'doubly toothed', definition: '<p>teeth on teeth.</p>', related: [] }
]);

test('glossary lookup resolves plurals and case', () => {
  assert.equal(glossary.lookup('Lobes').name, 'lobe');
  assert.equal(glossary.lookup('lobe').name, 'lobe');
  assert.equal(glossary.lookup('stem'), null);
});

test('glossary lookup borrows definitions from related terms', () => {
  const term = glossary.lookup('bulbel');
  assert.equal(term.definition, '<p>a small bulb.</p>');
  assert.equal(term.definedBy, 'bulblet');
});

test('glossary pattern skips stop terms but matches multi-word terms', () => {
  const matches = 'Flower lobes doubly  toothed'.match(glossary.pattern);
  assert.deepEqual(matches, ['lobes', 'doubly  toothed']);
});

test('glossary annotate makes profile terms interactive buttons while avoiding nested buttons inside lead buttons', () => {
  const created = [];
  const makeTextNode = (value, parent) => ({
    nodeValue: value,
    parentElement: parent,
    replacedWith: null,
    replaceWith(frag) {
      this.replacedWith = frag;
    }
  });

  const paragraph = { closest: () => null };
  const leadButton = { closest: sel => (sel === 'button' ? leadButton : null) };
  const textNodes = [
    makeTextNode('Leaf lobes are present.', paragraph),
    makeTextNode('Leaf lobes on lead.', leadButton)
  ];

  const prevDocument = globalThis.document;
  const prevNodeFilter = globalThis.NodeFilter;
  globalThis.NodeFilter = { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 };
  globalThis.document = {
    createTreeWalker(_root, _whatToShow, filter) {
      let i = -1;
      return {
        currentNode: null,
        nextNode() {
          while (++i < textNodes.length) {
            if (filter.acceptNode(textNodes[i]) === 1) {
              this.currentNode = textNodes[i];
              return true;
            }
          }
          return false;
        }
      };
    },
    createDocumentFragment() {
      const children = [];
      return {
        children,
        append(...items) {
          children.push(...items);
        }
      };
    },
    createElement(tag) {
      const attrs = {};
      const el = {
        tagName: tag.toUpperCase(),
        className: '',
        dataset: {},
        textContent: '',
        attrs,
        setAttribute(k, v) {
          attrs[k] = v;
        }
      };
      created.push(el);
      return el;
    }
  };

  try {
    glossary.annotate({});
  } finally {
    globalThis.document = prevDocument;
    globalThis.NodeFilter = prevNodeFilter;
  }

  assert.equal(created.length, 2);
  const [profileSpan, buttonSpan] = created;
  assert.equal(profileSpan.className, 'gloss');
  assert.equal(profileSpan.dataset.gloss, 'lobes');
  assert.equal(profileSpan.attrs.role, 'button');
  assert.equal(profileSpan.tabIndex, 0);

  assert.equal(buttonSpan.className, 'gloss');
  assert.equal(buttonSpan.dataset.gloss, 'lobes');
  assert.equal(buttonSpan.attrs.role, undefined);
  assert.equal(buttonSpan.tabIndex, undefined);
});

test('species search matches scientific and common names directly from species-index', () => {
  const id = 'e4bf52c9-a442-45ec-ad1f-7b7106764dbd';
  const compiledKeys = {
    1: compileDichotomousKey('1', {
      key_id: '1',
      key_title: 'Ranunculus',
      first_step: { root_node_id: 1 },
      items: [{ item_id: 1, item_name: 'Ranunculus amplus', url: `${VICFLORA_TAXON_URL}${id}` }],
      leads: []
    })
  };
  const rawDescriptions = {
    [id]: { name: 'Ranunculus amplus', rank: 'SPECIES', vernacular: 'Lacy River Buttercup', html: '<div class="description"><p>Herb.</p></div>' }
  };
  const { speciesIndex } = buildSpeciesIndexAndDescriptions(compiledKeys, {}, rawDescriptions);
  const index = loadSpeciesIndex({ taxa: speciesIndex });

  assert.equal(searchTaxa(index, 'ranun')[0].name, 'Ranunculus amplus');
  assert.equal(searchTaxa(index, 'buttercup')[0].name, 'Ranunculus amplus');
  assert.deepEqual(index.get(id).keys, ['1']);
  assert.equal(taxonUrlFromId(id), `${VICFLORA_TAXON_URL}${id}`);
});

test('compiled species-index precomputes subspecies, taxonomic scopes, and parent/child links', () => {
  const speciesId = '11111111-1111-1111-1111-111111111111';
  const subspId = '22222222-2222-2222-2222-222222222222';
  const genusId = '33333333-3333-3333-3333-333333333333';
  const compiledKeys = {
    10: compileDichotomousKey('10', {
      key_id: '10',
      key_title: 'Microsorum',
      first_step: { root_node_id: 1 },
      taxonomic_scope: {
        item_name: 'Microsorum',
        url: `${VICFLORA_TAXON_URL}${genusId}`
      },
      items: [
        {
          item_id: 1,
          item_name: 'microsorum pustulatum',
          url: `${VICFLORA_TAXON_URL}${speciesId}`
        }
      ],
      leads: []
    })
  };
  const rawDescriptions = {
    [genusId]: { name: 'Microsorum', rank: 'GENUS', vernacular: null },
    [speciesId]: { name: 'Microsorum pustulatum', rank: 'SPECIES', vernacular: 'Kangaroo Fern' },
    [subspId]: { name: 'Microsorum pustulatum subsp. pustulatum', rank: 'SUBSPECIES', vernacular: 'Kangaroo Fern' }
  };

  const { speciesIndex } = buildSpeciesIndexAndDescriptions(compiledKeys, {}, rawDescriptions);
  const index = loadSpeciesIndex({ taxa: speciesIndex });

  assert.equal(index.get(genusId).toKey, '10');
  assert.equal(index.get(speciesId).name, 'Microsorum pustulatum');
  assert.equal(index.get(subspId).name, 'Microsorum pustulatum subsp. pustulatum');
  assert.equal(index.get(subspId).parentId, speciesId);
  assert.deepEqual(index.get(speciesId).children, [subspId]);
  assert.deepEqual(index.get(subspId).keys, []);

  assert.equal(searchTaxa(index, 'microsorum pustulatum ssp')[0].id, subspId);
  assert.equal(searchTaxa(index, 'microsorum pustulatum subspecies')[0].id, subspId);

  assert.deepEqual(
    findInfraspecificTaxa(index, speciesId).map(entry => entry.id),
    [subspId]
  );
  assert.deepEqual(findInfraspecificTaxa(index, genusId), []);
  assert.deepEqual(findInfraspecificTaxa(index, subspId), []);
});

test('findSoleInfraspecificProfile resolves single-child species lacking a description in O(1)', () => {
  const spNoDesc = '11111111-1111-1111-1111-111111111111';
  const spNoDescVar = '22222222-2222-2222-2222-222222222222';
  const spWithDesc = '33333333-3333-3333-3333-333333333333';
  const spWithDescSubsp = '44444444-4444-4444-4444-444444444444';
  const spMulti = '55555555-5555-5555-5555-555555555555';
  const spMultiA = '66666666-6666-6666-6666-666666666666';
  const spMultiB = '77777777-7777-7777-7777-777777777777';

  const rawDescriptions = {
    [spNoDesc]: {
      name: 'Hibbertia fasciculata',
      rank: 'SPECIES',
      html: '<div class="notes"><p>1 variety in Victoria. Profile provided under variety.</p></div>'
    },
    [spNoDescVar]: {
      name: 'Hibbertia fasciculata var. prostrata',
      rank: 'VARIETY',
      html: '<div class="description"><p>Erect to spreading shrubs.</p></div>'
    },
    [spWithDesc]: {
      name: 'Acacia dealbata',
      rank: 'SPECIES',
      html: '<div class="description"><p>Tree or shrub.</p></div>'
    },
    [spWithDescSubsp]: {
      name: 'Acacia dealbata subsp. dealbata',
      rank: 'SUBSPECIES',
      html: '<div class="description"><p>Tall tree.</p></div>'
    },
    [spMulti]: {
      name: 'Sinapis alba',
      rank: 'SPECIES',
      html: '<div class="notes"><p>2 subspecies in Victoria.</p></div>'
    },
    [spMultiA]: {
      name: 'Sinapis alba subsp. alba',
      rank: 'SUBSPECIES',
      html: '<div class="description"><p>Subsp. alba.</p></div>'
    },
    [spMultiB]: {
      name: 'Sinapis alba subsp. dissecta',
      rank: 'SUBSPECIES',
      html: '<div class="description"><p>Subsp. dissecta.</p></div>'
    }
  };

  const { speciesIndex, descriptions: slimDescriptions } = buildSpeciesIndexAndDescriptions({}, {}, rawDescriptions);
  const index = loadSpeciesIndex({ taxa: speciesIndex });

  assert.equal(hasOwnDescription(slimDescriptions[spNoDesc]), false);
  assert.equal(hasOwnDescription(slimDescriptions[spWithDesc]), true);
  assert.equal(index.get(spNoDesc).soleChildId, spNoDescVar);
  assert.equal(index.get(spWithDesc).soleChildId, null);
  assert.equal(index.get(spMulti).soleChildId, null);

  const resolved = findSoleInfraspecificProfile(index, spNoDesc, slimDescriptions);
  assert.equal(resolved?.entry.id, spNoDescVar);
  assert.equal(resolved?.entry.rank, 'VARIETY');
  assert.equal(findSoleInfraspecificProfile(index, spWithDesc, slimDescriptions), null);
  assert.equal(findSoleInfraspecificProfile(index, spMulti, slimDescriptions), null);
});

test('bundled species-index resolves Hypericum perforatum and Hibbertia fasciculata sole infraspecific profiles', () => {
  const speciesIndexData = JSON.parse(fs.readFileSync(new URL('../web/public/data/species-index.json', import.meta.url), 'utf8'));
  const descriptions = JSON.parse(fs.readFileSync(new URL('../web/public/data/descriptions.json', import.meta.url), 'utf8')).taxa;
  const index = loadSpeciesIndex(speciesIndexData);

  const hypericum = findSoleInfraspecificProfile(index, '6494d110-7304-47b0-9e13-19ddf43d9224', descriptions);
  assert.equal(hypericum?.entry.name, 'Hypericum perforatum subsp. veronense');
  assert.equal(hasOwnDescription(hypericum?.taxon), true);

  const hibbertia = findSoleInfraspecificProfile(index, '68cbbf3e-7606-4126-9176-030173b88c18', descriptions);
  assert.equal(hibbertia?.entry.name, 'Hibbertia fasciculata var. prostrata');
  assert.equal(hasOwnDescription(hibbertia?.taxon), true);
});

test('findGenusSpecies returns sorted species for a genus statewide and filtered by bioregion', () => {
  const speciesIndexData = JSON.parse(fs.readFileSync(new URL('../web/public/data/species-index.json', import.meta.url), 'utf8'));
  const index = loadSpeciesIndex(speciesIndexData);

  const hibbertiaGenus = index.get('73ff9ddb-8eea-4734-86a6-b32984e34356');
  assert.equal(hibbertiaGenus?.rank, 'GENUS');
  const allHibbertia = findGenusSpecies(index, hibbertiaGenus);
  const mumHibbertia = findGenusSpecies(index, hibbertiaGenus, { bioregionCode: 'MuM' });

  assert.equal(allHibbertia.length, 38);
  assert.equal(mumHibbertia.length, 6);
  assert.ok(allHibbertia.every(sp => sp.rank === 'SPECIES' && /^Hibbertia\s/.test(sp.name)));
  assert.ok(
    allHibbertia.every((sp, i) => i === 0 || allHibbertia[i - 1].name.localeCompare(sp.name) <= 0),
    'species should be sorted alphabetically'
  );

  const acaciaGenus = [...index.values()].find(e => e.rank === 'GENUS' && e.name === 'Acacia');
  const allAcacia = findGenusSpecies(index, acaciaGenus);
  const mumAcacia = findGenusSpecies(index, acaciaGenus, { bioregionCode: 'MuM' });
  assert.ok(allAcacia.length > 100);
  assert.ok(mumAcacia.length > 0 && mumAcacia.length < allAcacia.length);

  // Cyathea has 5 species statewide and 0 in Murray Mallee.
  const cyatheaGenus = [...index.values()].find(e => e.rank === 'GENUS' && e.name === 'Cyathea');
  assert.equal(findGenusSpecies(index, cyatheaGenus).length, 5);
  assert.equal(findGenusSpecies(index, cyatheaGenus, { bioregionCode: 'MuM' }).length, 0);

  // Single-species genera without a sub-key (e.g. Neurachne) still resolve their Victorian species.
  const neurachneGenus = index.get('fbe112c1-ff3c-40c3-b90b-902d41324154');
  assert.equal(neurachneGenus?.rank, 'GENUS');
  const neurachneSpecies = findGenusSpecies(index, neurachneGenus);
  assert.equal(neurachneSpecies.length, 1);
  assert.equal(neurachneSpecies[0].name, 'Neurachne alopecuroidea');
  assert.ok(neurachneGenus.br > 0, 'single-species genus should inherit bioregions from its species');

  // Non-genus entries return an empty list.
  assert.deepEqual(findGenusSpecies(index, allHibbertia[0]), []);
});

test('compiled JSON bundles are minified and strip duplicated metadata', () => {
  for (const rel of [
    '../web/public/data/dichotomous-keys.json',
    '../web/public/data/multi-keys.json',
    '../web/public/data/species-index.json',
    '../web/public/data/descriptions.json',
    '../web/public/data/glossary.json',
    '../web/public/data/bioregions.json'
  ]) {
    const raw = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    assert.ok(!raw.includes('\n  '), `${rel} should be minified without pretty indentation`);
  }

  const dichRaw = fs.readFileSync(new URL('../web/public/data/dichotomous-keys.json', import.meta.url), 'utf8');
  assert.equal(dichRaw.includes(VICFLORA_TAXON_URL), false, 'dichotomous-keys.json must not repeat VicFlora taxon URL prefix');
  const dichData = JSON.parse(dichRaw);
  assert.ok(Array.isArray(dichData.searchableKeys) && dichData.searchableKeys.length > 0);
  const sampleKey = dichData.keys['1903'];
  assert.equal('source' in sampleKey, false);
  assert.equal('breadcrumbs' in sampleKey, false);
  assert.equal('created_by_id' in sampleKey, false);
  assert.equal('modified_by_id' in sampleKey, false);
  assert.equal('notes' in sampleKey, false);

  const descData = JSON.parse(fs.readFileSync(new URL('../web/public/data/descriptions.json', import.meta.url), 'utf8'));
  const sampleDesc = descData.taxa['6494d110-7304-47b0-9e13-19ddf43d9224'];
  assert.equal('name' in sampleDesc, false, 'descriptions.json omits index metadata moved to species-index.json');
  assert.equal('vernacular' in sampleDesc, false);
  assert.ok(typeof sampleDesc.html === 'string' && sampleDesc.html.length > 0);
});

test('stripInaccessibleFigureRefs removes printed Flora of Victoria figure refs without mangling citations', () => {
  assert.equal(
    stripInaccessibleFigureRefs('<p>rough with stiff, bristly hairs. Figure 219a.</p>', { glossary: true }),
    '<p>rough with stiff, bristly hairs.</p>'
  );
  assert.equal(
    stripInaccessibleFigureRefs('<p>either branched (Figure 218ff) or unbranched.</p>', { glossary: true }),
    '<p>either branched or unbranched.</p>'
  );
  assert.equal(
    stripInaccessibleFigureRefs('<p>e.g. axile (Figure 221h), basal (Figure 221d).</p>', { glossary: true }),
    '<p>e.g. axile, basal.</p>'
  );
  assert.equal(
    stripInaccessibleFigureRefs('<p>woolly hairs. Figure 219i; hairy with hairs ascending.</p>', { glossary: true }),
    '<p>woolly hairs; hairy with hairs ascending.</p>'
  );
  assert.equal(
    stripInaccessibleFigureRefs('<p>Green Wattle (Figure 131g). Flowers Dec.–Jan.</p>'),
    '<p>Green Wattle. Flowers Dec.–Jan.</p>'
  );
  // Academic citation prose in taxon descriptions is preserved.
  const citation = '<p>Font (2023) provide illustrations of the character states in Figure 1, as well as colour images.</p>';
  assert.equal(stripInaccessibleFigureRefs(citation), citation);

  const bundledGlossary = JSON.parse(
    fs.readFileSync(new URL('../web/public/data/glossary.json', import.meta.url), 'utf8')
  );
  const remaining = bundledGlossary.filter(
    term => term.definition && /\bfig(?:ure|s)?\.?\s*\d/i.test(term.definition)
  );
  assert.deepEqual(remaining, [], 'bundled glossary should have no remaining printed Figure references');
  const hispid = bundledGlossary.find(term => term.name === 'hispid');
  assert.equal(hispid?.definition, '<p>rough with stiff, bristly hairs.</p>');
});

test('normalizeMultiKeyTitle strips trailing "of Victoria" and "in Victoria"', () => {
  assert.equal(normalizeMultiKeyTitle('Multi access key to the Acacia of Victoria'), 'Acacia');
  assert.equal(normalizeMultiKeyTitle('Key to the eucalypts of Victoria2'), 'Eucalypts');
  assert.equal(normalizeMultiKeyTitle('Key to Brassicaceae in Victoria'), 'Brassicaceae');
  assert.equal(
    normalizeMultiKeyTitle('Multiaccess key to families of flowering plants in Victoria_updated Aug 2022'),
    'Families of Flowering Plants'
  );
});

test('app version badge is derived dynamically from the generated SW manifest', () => {
  const html = fs.readFileSync(new URL('../web/public/index.html', import.meta.url), 'utf8');
  const sw = fs.readFileSync(new URL('../web/public/service-worker.js', import.meta.url), 'utf8');
  const manifest = JSON.parse(
    fs.readFileSync(new URL('../web/public/data/manifest.json', import.meta.url), 'utf8')
  );
  const swManifestSrc = fs.readFileSync(new URL('../web/public/data/sw-manifest.js', import.meta.url), 'utf8');

  assert.match(html, /id="app-version"[^>]*class="app-version"/);
  assert.match(sw, /importScripts\('\.\/data\/sw-manifest\.js'\)/);
  assert.match(sw, /vicflora-shell-\$\{MANIFEST\.shellHash\}/);
  assert.ok(/^[a-f0-9]{12}$/.test(manifest.shellHash));
  assert.ok(swManifestSrc.includes(manifest.shellHash));
});

test('summarizeClassification extracts kingdom through family and ignores lower ranks', () => {
  assert.equal(summarizeClassification(null), null);
  assert.equal(summarizeClassification([]), null);
  assert.deepEqual(
    summarizeClassification([
      { id: 'k1', taxonRank: 'KINGDOM', taxonName: { fullName: 'Plantae' } },
      { id: 'p1', taxonRank: 'PHYLUM', taxonName: { fullName: 'Tracheophyta' } },
      { id: 'c1', taxonRank: 'CLASS', taxonName: { fullName: 'Magnoliopsida' } },
      { id: 'o1', taxonRank: 'ORDER', taxonName: { fullName: 'Ranunculales' } },
      { id: 'f1', taxonRank: 'FAMILY', taxonName: { fullName: 'Ranunculaceae' } },
      { id: 'g1', taxonRank: 'GENUS', taxonName: { fullName: 'Ranunculus' } }
    ]),
    {
      kingdom: { name: 'Plantae', id: 'k1' },
      phylum: { name: 'Tracheophyta', id: 'p1' },
      class: { name: 'Magnoliopsida', id: 'c1' },
      order: { name: 'Ranunculales', id: 'o1' },
      family: { name: 'Ranunculaceae', id: 'f1' }
    }
  );
});

test('buildSpeciesIndexAndDescriptions deduplicates classifications, strips unbundled ids, and inherits for synonyms', () => {
  const familyId = '11111111-1111-1111-1111-111111111111';
  const genusId = '22222222-2222-2222-2222-222222222222';
  const speciesId = '33333333-3333-3333-3333-333333333333';
  const synonymId = '44444444-4444-4444-4444-444444444444';
  const unbundledOrderId = '99999999-9999-9999-9999-999999999999';

  const rawClassifications = [
    {
      kingdom: { name: 'Plantae', id: '00000000-0000-0000-0000-000000000001' },
      phylum: { name: 'Tracheophyta' },
      class: { name: 'Magnoliopsida' },
      order: { name: 'Ranunculales', id: unbundledOrderId },
      family: { name: 'Ranunculaceae', id: familyId }
    }
  ];
  const rawDescriptions = {
    [familyId]: { name: 'Ranunculaceae', rank: 'FAMILY' },
    [genusId]: { name: 'Ranunculus', rank: 'GENUS', cls: 0 },
    [speciesId]: { name: 'Ranunculus acris', rank: 'SPECIES', cls: 0, html: '<div class="notes"><p>Note.</p></div>' },
    [synonymId]: { name: 'Ranunculus acris var. old', rank: 'VARIETY', cls: null }
  };

  const { descriptions, classifications } = buildSpeciesIndexAndDescriptions(
    {},
    {},
    rawDescriptions,
    [],
    rawClassifications
  );

  assert.equal(classifications.length, 1);
  assert.equal(descriptions[genusId].cls, 0);
  assert.equal(descriptions[speciesId].cls, 0);
  assert.equal(descriptions[synonymId].cls, 0, 'synonym inherits classification from parent/genus');

  const resolved = resolveTaxonClassification(descriptions[speciesId], classifications);
  assert.deepEqual(resolved, [
    { key: 'kingdom', label: 'Kingdom', name: 'Plantae', id: null },
    { key: 'phylum', label: 'Phylum', name: 'Tracheophyta', id: null },
    { key: 'class', label: 'Class', name: 'Magnoliopsida', id: null },
    { key: 'order', label: 'Order', name: 'Ranunculales', id: null },
    { key: 'family', label: 'Family', name: 'Ranunculaceae', id: familyId }
  ]);
});

test('bundled descriptions.json includes higher classification for species and families', () => {
  const bundle = JSON.parse(
    fs.readFileSync(new URL('../web/public/data/descriptions.json', import.meta.url), 'utf8')
  );
  assert.ok(Array.isArray(bundle.classifications) && bundle.classifications.length > 200);

  const ranunculus = resolveTaxonClassification(
    bundle.taxa['420da6df-cb4f-4750-b72a-ff49dbe222da'],
    bundle.classifications
  );
  assert.deepEqual(
    ranunculus.map(r => [r.key, r.name]),
    [
      ['kingdom', 'Plantae'],
      ['phylum', 'Tracheophyta'],
      ['class', 'Magnoliopsida'],
      ['order', 'Ranunculales'],
      ['family', 'Ranunculaceae']
    ]
  );
  assert.ok(ranunculus.find(r => r.key === 'family')?.id, 'bundled family should include linkable taxon id');

  const acrobolbaceae = resolveTaxonClassification(
    bundle.taxa['8f3a2e8a-dca3-4d4c-a3d0-5079a531e257'],
    bundle.classifications
  );
  assert.deepEqual(
    acrobolbaceae.map(r => [r.key, r.name]),
    [
      ['kingdom', 'Plantae'],
      ['phylum', 'Marchantiophyta'],
      ['class', 'Jungermanniopsida'],
      ['order', 'Jungermanniales']
    ]
  );
});

test('summarizeEstablishment and formatEstablishmentNote encode and format native/introduced status', () => {
  assert.equal(summarizeEstablishment({ establishmentMeans: 'NATIVE', degreeOfEstablishment: 'NATIVE' }), 'native');
  assert.equal(
    summarizeEstablishment({ establishmentMeans: 'NATIVE', degreeOfEstablishment: 'NATIVE', endemic: true }),
    'native:endemic'
  );
  assert.equal(
    summarizeEstablishment({ establishmentMeans: 'NATIVE', hasIntroducedOccurrences: true }),
    'native:introduced'
  );
  assert.equal(
    summarizeEstablishment({ establishmentMeans: 'NATIVE', endemic: true, hasIntroducedOccurrences: true }),
    'native:endemic:introduced'
  );
  assert.equal(
    summarizeEstablishment({ establishmentMeans: 'INTRODUCED', degreeOfEstablishment: 'NATURALISED' }),
    'introduced:naturalised'
  );
  assert.equal(
    summarizeEstablishment({ establishmentMeans: 'INTRODUCED', degreeOfEstablishment: 'ADVENTIVE' }),
    'introduced:adventive'
  );
  assert.equal(
    summarizeEstablishment({ establishmentMeans: 'INTRODUCED', degreeOfEstablishment: null }),
    'introduced'
  );
  assert.equal(summarizeEstablishment({ establishmentMeans: 'UNCERTAIN' }), 'uncertain');
  assert.equal(summarizeEstablishment({ establishmentMeans: null }), null);

  assert.equal(formatEstablishmentNote('native'), 'Native to Victoria.');
  assert.equal(formatEstablishmentNote('native:endemic'), 'Native and endemic to Victoria.');
  assert.equal(
    formatEstablishmentNote('native:introduced'),
    'Native to Victoria (also naturalised in some areas).'
  );
  assert.equal(
    formatEstablishmentNote('native:endemic:introduced'),
    'Native and endemic to Victoria (also naturalised in some areas).'
  );
  assert.equal(formatEstablishmentNote('introduced'), 'Introduced in Victoria.');
  assert.equal(formatEstablishmentNote('introduced:naturalised'), 'Introduced (naturalised) in Victoria.');
  assert.equal(formatEstablishmentNote('introduced:adventive'), 'Introduced (adventive) in Victoria.');
  assert.equal(formatEstablishmentNote('uncertain'), 'Origin in Victoria uncertain.');
  assert.equal(formatEstablishmentNote(null), '');

  const bundle = JSON.parse(
    fs.readFileSync(new URL('../web/public/data/descriptions.json', import.meta.url), 'utf8')
  );
  // Ranunculus graniticola (native)
  assert.equal(bundle.taxa['1f6dce03-05c0-4cef-8cd6-5ccd03a852b4']?.est, 'native');
  // Hypericum perforatum subsp. veronense (introduced, naturalised)
  assert.equal(bundle.taxa['dcd38c5f-2cb8-45c4-bc33-66242ca0fa8e']?.est, 'introduced:naturalised');
});
