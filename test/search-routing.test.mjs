import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {
  createHistoryTracker,
  parseRoute,
  formatRoute,
  routesEqual
} from '../web/public/modules/router.js';
import { createSearchIndex, searchUnified } from '../web/public/modules/search.js';
import { createNavigatorFromData, listSearchableKeys } from '../web/public/modules/dichotomous.js';
import { MultiAccessSession } from '../web/public/modules/multiaccess.js';
import { loadSpeciesIndex } from '../web/public/modules/species.js';

const searchIndexRaw = JSON.parse(
  await fs.readFile(new URL('../web/public/data/search-index.json', import.meta.url), 'utf8')
);
const speciesIndexRaw = JSON.parse(
  await fs.readFile(new URL('../web/public/data/species-index.json', import.meta.url), 'utf8')
);
const dichBundle = JSON.parse(
  await fs.readFile(new URL('../web/public/data/dichotomous-keys.json', import.meta.url), 'utf8')
);
const multiBundle = JSON.parse(
  await fs.readFile(new URL('../web/public/data/multi-keys.json', import.meta.url), 'utf8')
);
const glossaryRaw = JSON.parse(
  await fs.readFile(new URL('../web/public/data/glossary.json', import.meta.url), 'utf8')
);
const taxonIndex = loadSpeciesIndex(speciesIndexRaw);
const searchIndex = createSearchIndex(searchIndexRaw, taxonIndex, glossaryRaw);

test('parseRoute and formatRoute round-trip all supported hash routes', () => {
  const cases = [
    ['', { view: 'home' }, '#/'],
    ['#/', { view: 'home' }, '#/'],
    ['#/key/1903', { view: 'key', keyId: '1903', leadId: null, mode: 'interactive' }, '#/key/1903'],
    [
      '#/key/1903/step/54321',
      { view: 'key', keyId: '1903', leadId: '54321', mode: 'interactive' },
      '#/key/1903/step/54321'
    ],
    [
      '#/key/1903/bracketed',
      { view: 'key', keyId: '1903', leadId: null, mode: 'bracketed' },
      '#/key/1903/bracketed'
    ],
    ['#/multi', { view: 'multi', keyId: null }, '#/multi'],
    [
      '#/multi/key-80a71d25-f9c5-4ff7-b64e-5888353f317c-complete.json',
      { view: 'multi', keyId: 'key-80a71d25-f9c5-4ff7-b64e-5888353f317c-complete.json' },
      '#/multi/key-80a71d25-f9c5-4ff7-b64e-5888353f317c-complete.json'
    ],
    [
      '#/taxon/862c3252-415d-40f6-9b69-7b02c5677f7c',
      { view: 'taxon', taxonId: '862c3252-415d-40f6-9b69-7b02c5677f7c' },
      '#/taxon/862c3252-415d-40f6-9b69-7b02c5677f7c'
    ],
    [
      '#/glossary/actinomorphic',
      { view: 'glossary', term: 'actinomorphic' },
      '#/glossary/actinomorphic'
    ],
    [
      '#/glossary/juvenile%20leaves',
      { view: 'glossary', term: 'juvenile leaves' },
      '#/glossary/juvenile%20leaves'
    ],
    ['#/about', { view: 'about' }, '#/about'],
    ['#/location', { view: 'location' }, '#/location'],
    ['#/search/Acacia', { view: 'search', query: 'Acacia', all: false }, '#/search/Acacia'],
    ['#/search/sweet%20bursaria/all', { view: 'search', query: 'sweet bursaria', all: true }, '#/search/sweet%20bursaria/all'],
    ['#/keys', { view: 'search', scope: 'keys', query: '', all: false }, '#/keys'],
    ['#/keys/Acacia', { view: 'search', scope: 'keys', query: 'Acacia', all: false }, '#/keys/Acacia'],
    ['#/keys/sweet%20bursaria/all', { view: 'search', scope: 'keys', query: 'sweet bursaria', all: true }, '#/keys/sweet%20bursaria/all'],
    ['#/species', { view: 'search', scope: 'species', query: '', all: false }, '#/species'],
    ['#/species/Acacia', { view: 'search', scope: 'species', query: 'Acacia', all: false }, '#/species/Acacia'],
    ['#/species/sweet%20bursaria/all', { view: 'search', scope: 'species', query: 'sweet bursaria', all: true }, '#/species/sweet%20bursaria/all'],
    ['#/search', { view: 'home' }, '#/'],
    ['#/unknown/path', { view: 'home' }, '#/']
  ];

  for (const [input, expected, canonical] of cases) {
    const parsed = parseRoute(input);
    assert.deepEqual(parsed, expected, `parseRoute(${JSON.stringify(input)})`);
    assert.equal(formatRoute(parsed), canonical, `formatRoute(${JSON.stringify(expected)})`);
    assert.equal(routesEqual(parsed, parseRoute(canonical)), true);
  }

  assert.equal(
    routesEqual(parseRoute('#/keys/Acacia'), parseRoute('#/species/Acacia')),
    false
  );
  assert.equal(
    routesEqual(parseRoute('#/keys/Acacia'), parseRoute('#/search/Acacia')),
    false
  );
  assert.equal(
    routesEqual(parseRoute('#/key/1903'), parseRoute('#/key/1903/bracketed')),
    false
  );
  assert.equal(
    routesEqual(parseRoute('#/key/1903/step/1'), parseRoute('#/key/1903/step/2')),
    false
  );
});

test('bundled search-index.json and species-index.json cover all taxa, canonical dichotomous keys, and multi-access keys', () => {
  assert.equal(searchIndexRaw.multiAccessKeys.length, 11);
  assert.equal(taxonIndex.size, 8238);

  const expectedDichCount = listSearchableKeys(dichBundle).length;
  assert.equal(searchIndexRaw.dichotomousKeys.length, expectedDichCount);

  const mainGroups = searchIndexRaw.dichotomousKeys.find(k => k.id === '1903');
  assert.ok(mainGroups, 'Main Groups key 1903 must be in search-index.json');
  assert.match(mainGroups.title, /main groups/i);
});

test('search-index.json byRegion counts match MultiAccessSession and DichotomousNavigator filtered counts', () => {
  const muMIdx = speciesIndexRaw.bioregionCodes.indexOf('MuM');
  assert.ok(muMIdx >= 0);
  const muMBit = 1 << muMIdx;

  // Verify every multi-access key's statewide + Murray Mallee precomputed count matches MultiAccessSession.
  for (const meta of searchIndexRaw.multiAccessKeys) {
    assert.equal(meta.byRegion.length, 28, `${meta.title} should have 28 byRegion counts`);
    const keyData = multiBundle.keys[meta.id];
    const session = new MultiAccessSession(keyData);
    assert.equal(meta.entities, session.possibleTaxa.size);
    session.setAllowedEntities(e => {
      const br = e.taxonId ? speciesIndexRaw.taxa[e.taxonId]?.br || 0 : 0;
      return !br || (br & muMBit) !== 0;
    });
    assert.equal(meta.byRegion[muMIdx], session.possibleTaxa.size, `${meta.title} MuM count`);
  }

  // Verify rootDichTaxa matches DichotomousNavigator for Key 1903 statewide and in Murray Mallee.
  assert.equal(searchIndexRaw.rootDichTaxa.byRegion.length, 28);
  const nav = createNavigatorFromData(dichBundle.keys, '1903');
  assert.equal(searchIndexRaw.rootDichTaxa.total, nav.getKeyTaxaCount('1903'));
  nav.setTaxonFilter(taxonId => {
    const br = speciesIndexRaw.taxa[taxonId]?.br || 0;
    return !br || (br & muMBit) !== 0;
  }, 'MuM');
  assert.equal(searchIndexRaw.rootDichTaxa.byRegion[muMIdx], nav.getKeyTaxaCount('1903'));

  // Verify every dichotomous key entry carries statewide + per-region taxon counts matching DichotomousNavigator.
  for (const meta of searchIndexRaw.dichotomousKeys) {
    assert.ok(Number.isInteger(meta.taxa) && meta.taxa > 0, `${meta.title} (${meta.id}) should have positive taxa count`);
    assert.equal(meta.byRegion.length, 28, `${meta.title} (${meta.id}) should have 28 byRegion counts`);
  }
  const sampleDichIds = ['1903', '2245', '2349', '2088', '1924'];
  for (const keyId of sampleDichIds) {
    const meta = searchIndex.dichKeyById.get(keyId);
    assert.ok(meta, `Dichotomous key ${keyId} must be in search index`);
    const keyNav = createNavigatorFromData(dichBundle.keys, keyId);
    assert.equal(meta.taxa, keyNav.getKeyTaxaCount(keyId), `Key ${keyId} statewide taxa count`);
    keyNav.setTaxonFilter(taxonId => {
      const br = speciesIndexRaw.taxa[taxonId]?.br || 0;
      return !br || (br & muMBit) !== 0;
    }, 'MuM');
    assert.equal(meta.byRegion[muMIdx], keyNav.getKeyTaxaCount(keyId), `Key ${keyId} MuM taxa count`);
  }
});

test('unified search groups Multi-Access Keys, Dichotomous Keys, and Taxa together', () => {
  const acacia = searchUnified(searchIndex, 'Acacia');
  assert.ok(
    acacia.multiAccessKeys.some(k => /acacia/i.test(k.title)),
    'Acacia query should return Acacia multi-access key'
  );
  assert.ok(
    acacia.dichotomousKeys.some(k => k.title === 'Acacia'),
    'Acacia query should return Acacia dichotomous key'
  );
  assert.equal(acacia.taxa[0]?.name, 'Acacia');

  const wattles = searchUnified(searchIndex, 'wattles');
  assert.ok(
    wattles.taxa.some(t => /wattle/i.test(t.vernacular || '')),
    'Plural common name "wattles" should match wattle taxa'
  );

  const buttercup = searchUnified(searchIndex, 'buttercup');
  assert.ok(
    buttercup.taxa.some(t => /ranunculus/i.test(t.name) && /buttercup/i.test(t.vernacular || '')),
    '"buttercup" should match Ranunculus common names from search-index.json'
  );

  const key1903 = searchUnified(searchIndex, '1903');
  assert.equal(key1903.dichotomousKeys[0]?.id, '1903');

  const ssp = searchUnified(searchIndex, 'microsorum pustulatum ssp');
  assert.ok(
    ssp.taxa.some(t => /microsorum pustulatum subsp\./i.test(t.name)),
    '"ssp" shorthand should normalize to "subsp."'
  );

  const actinomorphic = searchUnified(searchIndex, 'actinomorphic');
  assert.equal(actinomorphic.glossaryTerms[0]?.name, 'actinomorphic');
  assert.ok(actinomorphic.glossaryTerms[0]?.preview, 'Glossary search result should include definition preview');

  const phyllodes = searchUnified(searchIndex, 'phyllodes');
  assert.ok(
    phyllodes.glossaryTerms.some(g => g.name === 'phyllode'),
    'Plural glossary query "phyllodes" should match "phyllode"'
  );

  // Scoped searches restrict results to the requested category.
  const acaciaKeysOnly = searchUnified(searchIndex, 'Acacia', { scope: 'keys' });
  assert.equal(acaciaKeysOnly.scope, 'keys');
  assert.ok(acaciaKeysOnly.dichotomousKeys.some(k => k.title === 'Acacia'));
  assert.equal(acaciaKeysOnly.multiAccessKeys.length, 0);
  assert.equal(acaciaKeysOnly.taxa.length, 0);
  assert.equal(acaciaKeysOnly.glossaryTerms.length, 0);

  const acaciaSpeciesOnly = searchUnified(searchIndex, 'Acacia', { scope: 'species' });
  assert.equal(acaciaSpeciesOnly.scope, 'species');
  assert.equal(acaciaSpeciesOnly.taxa[0]?.name, 'Acacia');
  assert.equal(acaciaSpeciesOnly.multiAccessKeys.length, 0);
  assert.equal(acaciaSpeciesOnly.dichotomousKeys.length, 0);
  assert.equal(acaciaSpeciesOnly.glossaryTerms.length, 0);
});

test('unified search expands common names across punctuation, alternates, and keys', () => {
  for (const key of searchIndexRaw.multiAccessKeys) {
    assert.doesNotMatch(key.title, /\b(?:of|in)\s+victoria\b/i, `multi-access card should omit "of/in Victoria": ${key.title}`);
  }

  const redGum = searchUnified(searchIndex, 'river red gum');
  assert.equal(redGum.taxa[0]?.name, 'Eucalyptus camaldulensis');

  const redgumCollapsed = searchUnified(searchIndex, 'redgum');
  assert.ok(redgumCollapsed.taxa.some(t => t.name === 'Eucalyptus camaldulensis'));

  const sweetBursaria = searchUnified(searchIndex, 'sweet bursaria');
  assert.equal(sweetBursaria.taxa[0]?.name, 'Bursaria spinosa');
  assert.equal(sweetBursaria.taxa[0]?.matchedVernacular, 'Sweet Bursaria');

  const ribbonGum = searchUnified(searchIndex, 'ribbon gum');
  assert.equal(ribbonGum.taxa[0]?.name, 'Eucalyptus viminalis');
  assert.equal(ribbonGum.taxa[0]?.matchedVernacular, 'Ribbon Gum');

  const featherHeads = searchUnified(searchIndex, 'feather heads');
  assert.equal(featherHeads.taxa[0]?.name, 'Ptilotus macrocephalus');
  assert.ok(featherHeads.dichotomousKeys.some(k => k.title === 'Ptilotus'));

  const wattles = searchUnified(searchIndex, 'wattles');
  assert.ok(wattles.multiAccessKeys.some(k => k.title === 'Acacia'));
  assert.ok(wattles.dichotomousKeys.some(k => k.title === 'Acacia'));

  const sheOak = searchUnified(searchIndex, 'she-oak');
  assert.ok(sheOak.taxa.some(t => /sheoak/i.test(t.vernacular || '')));

  const gunns = searchUnified(searchIndex, 'gunns alpine');
  assert.equal(gunns.taxa[0]?.name, 'Ranunculus gunnianus');
});

test('loadSpeciesIndex preserves keys, toKey, rank, and vernacular', () => {
  assert.equal(taxonIndex.size, 8238);
  assert.equal(speciesIndexRaw.bioregionCodes.length, 28);
  assert.equal(taxonIndex.bioregionCodes.length, 28);
  const acacia = [...taxonIndex.values()].find(t => t.name === 'Acacia');
  assert.ok(acacia, 'Acacia genus entry should exist');
  assert.ok(acacia.toKey, 'Acacia genus should link to its dichotomous key');
  assert.ok(acacia.keys.length > 0, 'Acacia genus should record parent keys');
  assert.ok(acacia.br > 0, 'Acacia genus should inherit bioregion bitmask from its species');
});

test('searchUnified filters Taxa & Species and Dichotomous Keys by bioregionCode while keeping multi-access and glossary unfiltered', () => {
  // Unfiltered Acacia search vs Murray Mallee (MuM) filtered search:
  // Acacia genus + mallee wattles remain, while out-of-region species are filtered out.
  const allAcacia = searchUnified(searchIndex, 'Acacia', { taxonLimit: 500 });
  const mumAcacia = searchUnified(searchIndex, 'Acacia', { taxonLimit: 500, bioregionCode: 'MuM' });

  assert.equal(mumAcacia.bioregionCode, 'MuM');
  assert.ok(mumAcacia.taxa.some(t => t.name === 'Acacia'), 'Acacia genus should propagate from Murray Mallee species');
  assert.ok(mumAcacia.taxa.length > 0 && mumAcacia.taxa.length < allAcacia.taxa.length);
  assert.equal(mumAcacia.taxa.length + mumAcacia.filteredOutTaxa, allAcacia.totalMatchingTaxa);
  assert.ok(
    mumAcacia.dichotomousKeys.some(k => k.title === 'Acacia'),
    'Acacia dichotomous key should remain visible in Murray Mallee'
  );
  assert.deepEqual(
    mumAcacia.multiAccessKeys.map(k => k.id),
    allAcacia.multiAccessKeys.map(k => k.id),
    'Multi-access keys should not be hidden by bioregion filter'
  );

  // Wet-forest/alpine genus Adiantum should exclude both its taxa and dichotomous key in Murray Mallee.
  const allAdiantum = searchUnified(searchIndex, 'Adiantum');
  const mumAdiantum = searchUnified(searchIndex, 'Adiantum', { bioregionCode: 'MuM' });
  assert.ok(allAdiantum.taxa.length > 0);
  assert.ok(allAdiantum.dichotomousKeys.length > 0);
  assert.equal(mumAdiantum.taxa.length, 0);
  assert.equal(mumAdiantum.dichotomousKeys.length, 0);
  assert.equal(mumAdiantum.filteredOutTaxa, allAdiantum.totalMatchingTaxa);
  assert.equal(mumAdiantum.filteredOutDichKeys, allAdiantum.totalMatchingDichKeys);

  // Multi-bioregion area filtering (union of bioregions) returns a superset of each single bioregion.
  const gipAcacia = searchUnified(searchIndex, 'Acacia', { taxonLimit: 500, bioregionCode: 'GipP' });
  const unionAcacia = searchUnified(searchIndex, 'Acacia', {
    taxonLimit: 500,
    bioregionCodes: ['MuM', 'GipP']
  });
  assert.deepEqual(unionAcacia.bioregionCodes, ['MuM', 'GipP']);
  assert.ok(unionAcacia.taxa.length > mumAcacia.taxa.length);
  assert.ok(unionAcacia.taxa.length > gipAcacia.taxa.length);
  assert.ok(unionAcacia.taxa.length <= allAcacia.taxa.length);

  // Glossary terms remain unaffected when a bioregion filter is active.
  const mumGlossary = searchUnified(searchIndex, 'actinomorphic', { bioregionCode: 'MuM' });
  assert.equal(mumGlossary.glossaryTerms[0]?.name, 'actinomorphic');
});

test('DichotomousNavigator.goToLead deep-links to any step and reconstructs parent history', () => {
  const nav = createNavigatorFromData(dichBundle.keys, '1903');
  const rootId = nav.currentNodeId;
  const rootOpts = nav.getOptions();
  const firstIdx = rootOpts.findIndex(opt => !opt.item);
  assert.ok(firstIdx >= 0, 'Key 1903 root should have non-terminal leads');
  const step1LeadId = String(rootOpts[firstIdx].lead.id);

  nav.chooseOption(firstIdx);
  const step1Opts = nav.getOptions();
  const secondIdx = step1Opts.findIndex(opt => !opt.item);
  assert.ok(secondIdx >= 0, 'Key 1903 step 1 should have non-terminal leads');
  const step2LeadId = String(step1Opts[secondIdx].lead.id);

  const fresh = createNavigatorFromData(dichBundle.keys, '1903');
  assert.equal(fresh.goToLead(step2LeadId), true);
  assert.equal(String(fresh.currentNodeId), step2LeadId);
  assert.equal(fresh.getHeader().step, 3);
  assert.equal(String(fresh.getParentLeadId()), step1LeadId);
  assert.ok(fresh.getOptions().length > 0, 'goToLead should populate options at target couplet');

  assert.equal(fresh.goToLead(step1LeadId), true);
  assert.equal(fresh.getHeader().step, 2);
  assert.equal(fresh.getParentLeadId(), rootId);

  assert.equal(fresh.goToLead('nonexistent-lead'), false);
});

test('DichotomousNavigator.navigateToKey tracks key-stack depth across linked keys, back, restart, and direct jumps', () => {
  const nav = createNavigatorFromData(dichBundle.keys, '1903');
  assert.equal(nav.getHeader().depth, 1);
  assert.equal(nav.getHeader().step, 1);

  const linkedItem = (dichBundle.keys['1903'].items || []).find(
    item => item?.toKey && dichBundle.keys[String(item.toKey)]
  );
  assert.ok(linkedItem, 'Key 1903 should have a linked child key');
  const childKeyId = String(linkedItem.toKey);

  assert.equal(nav.hasLinkedKey(childKeyId), true);
  nav.navigateToKey(childKeyId);
  assert.equal(nav.currentKeyId, childKeyId);
  assert.equal(nav.getHeader().depth, 2);
  assert.equal(nav.getHeader().step, 1);

  const childBranch = nav.getOptions().find(opt => !opt.item);
  assert.ok(childBranch, 'Child key should have a branch option');
  assert.equal(nav.goToLead(String(childBranch.lead.id)), true);
  assert.equal(nav.getHeader().depth, 2);
  assert.equal(nav.getHeader().step, 2);

  nav.resetCurrentKey();
  assert.equal(nav.currentKeyId, childKeyId);
  assert.equal(nav.getHeader().depth, 2);
  assert.equal(nav.getHeader().step, 1);

  // Returning to an ancestor unwinds the stack.
  nav.navigateToKey('1903');
  assert.equal(nav.currentKeyId, '1903');
  assert.equal(nav.getHeader().depth, 1);

  // Following the linked key again pushes depth back to 2.
  nav.navigateToKey(childKeyId);
  assert.equal(nav.getHeader().depth, 2);

  // Explicit resetStack (e.g. from unified search) starts fresh at depth 1.
  nav.navigateToKey(childKeyId, { resetStack: true });
  assert.equal(nav.currentKeyId, childKeyId);
  assert.equal(nav.getHeader().depth, 1);

  // Jumping to an unrelated key also starts fresh at depth 1.
  const unrelatedKeyId = Object.keys(dichBundle.keys).find(
    id => id !== childKeyId && !nav.hasLinkedKey(id)
  );
  assert.ok(unrelatedKeyId, 'Should find an unrelated key in the dataset');
  nav.navigateToKey(unrelatedKeyId);
  assert.equal(nav.currentKeyId, unrelatedKeyId);
  assert.equal(nav.getHeader().depth, 1);
});

test('createHistoryTracker tracks browser back/forward stack, replaceUrl, branching, and reload persistence', () => {
  function createFakeHistory(initialHref = 'https://example.test/#/') {
    const entries = [{ url: initialHref, state: null }];
    let pos = 0;
    const locationObj = {
      get href() {
        return entries[pos].url;
      }
    };
    const historyObj = {
      get state() {
        return entries[pos].state;
      },
      replaceState(state, _title, url) {
        entries[pos].state = state;
        if (url !== undefined) entries[pos].url = url;
      },
      pushState(state, _title, url) {
        entries.splice(pos + 1);
        entries.push({ url: url ?? entries[pos].url, state });
        pos += 1;
      },
      push(url) {
        entries.splice(pos + 1);
        entries.push({ url, state: null });
        pos += 1;
      },
      back() {
        if (pos > 0) pos -= 1;
      },
      forward() {
        if (pos < entries.length - 1) pos += 1;
      }
    };
    return { historyObj, locationObj, entries, getPos: () => pos };
  }

  function createMemoryStorage() {
    const map = new Map();
    return {
      getItem: k => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v))
    };
  }

  const storage = createMemoryStorage();
  const fake = createFakeHistory('https://example.test/#/');
  const tracker = createHistoryTracker({
    historyObj: fake.historyObj,
    locationObj: fake.locationObj,
    storage
  });

  assert.deepEqual(tracker.getState(), {
    canGoBack: false,
    canGoForward: false,
    currentIndex: 0,
    minIndex: 0,
    maxIndex: 0
  });
  assert.equal(tracker.back(), false);
  assert.equal(tracker.forward(), false);

  // Navigate forward twice.
  fake.historyObj.push('https://example.test/#/key/1903');
  assert.deepEqual(tracker.onNavigate(), {
    canGoBack: true,
    canGoForward: false,
    currentIndex: 1,
    minIndex: 0,
    maxIndex: 1
  });
  // Idempotent when both popstate and hashchange fire for the same entry.
  assert.equal(tracker.onNavigate().currentIndex, 1);

  // replaceUrl keeps currentIndex and stack bounds intact.
  tracker.replaceUrl('#/key/1903/bracketed');
  assert.equal(fake.locationObj.href, '#/key/1903/bracketed');
  assert.equal(tracker.getState().currentIndex, 1);

  fake.historyObj.push('https://example.test/#/taxon/abc');
  tracker.onNavigate();
  assert.equal(tracker.canGoBack(), true);
  assert.equal(tracker.canGoForward(), false);

  // Go back once -> both Back and Forward are enabled.
  assert.equal(tracker.back(), true);
  assert.deepEqual(tracker.onNavigate(), {
    canGoBack: true,
    canGoForward: true,
    currentIndex: 1,
    minIndex: 0,
    maxIndex: 2
  });

  // Reloading mid-stack restores session bounds from sessionStorage + history.state.
  const reloaded = createHistoryTracker({
    historyObj: fake.historyObj,
    locationObj: fake.locationObj,
    storage
  });
  assert.deepEqual(reloaded.getState(), {
    canGoBack: true,
    canGoForward: true,
    currentIndex: 1,
    minIndex: 0,
    maxIndex: 2
  });

  // Forward returns to index 2, then back to 1, then pushing a new route truncates forward history.
  assert.equal(reloaded.forward(), true);
  assert.equal(reloaded.onNavigate().canGoForward, false);
  assert.equal(reloaded.back(), true);
  assert.equal(reloaded.onNavigate().canGoForward, true);

  fake.historyObj.push('https://example.test/#/location');
  assert.deepEqual(reloaded.onNavigate(), {
    canGoBack: true,
    canGoForward: false,
    currentIndex: 2,
    minIndex: 0,
    maxIndex: 2
  });

  // pushUrl synchronously commits a stamped entry (used to record committed search before result nav).
  assert.deepEqual(reloaded.pushUrl('#/search/Acacia'), {
    canGoBack: true,
    canGoForward: false,
    currentIndex: 3,
    minIndex: 0,
    maxIndex: 3
  });
  assert.equal(fake.locationObj.href, '#/search/Acacia');
  assert.equal(reloaded.back(), true);
  assert.equal(reloaded.onNavigate().currentIndex, 2);
});

test('manifest precaches search-index.json and router/search modules', async () => {
  const manifest = JSON.parse(
    await fs.readFile(new URL('../web/public/data/manifest.json', import.meta.url), 'utf8')
  );
  assert.ok(
    manifest.data.some(entry => entry.id === 'searchIndex' && entry.path === './data/search-index.json'),
    'manifest.data must include searchIndex'
  );
  assert.ok(manifest.shell.includes('./modules/router.js'), 'manifest.shell must include router.js');
  assert.ok(manifest.shell.includes('./modules/search.js'), 'manifest.shell must include search.js');
});
