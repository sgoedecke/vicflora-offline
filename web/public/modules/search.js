function normalizeQuery(query) {
  return String(query || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/\b(?:ssp\.?|subspecies)\b/g, 'subsp.');
}

function normalizeCommonText(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[-/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function collapseCommonText(text) {
  return normalizeCommonText(text).replace(/\s+/g, '');
}

function singularVariants(q) {
  const variants = [];
  if (q.length < 4 || q.includes(' ')) return variants;
  if (q.endsWith('ies') && q.length >= 5) {
    variants.push(`${q.slice(0, -3)}y`);
  }
  if (/(?:shes|ches|sses|xes|zes)$/.test(q) && q.length >= 5) {
    variants.push(q.slice(0, -2));
  }
  if (q.endsWith('s') && !q.endsWith('ss')) {
    variants.push(q.slice(0, -1));
  }
  return variants;
}

function hasWordPrefix(text, q) {
  let idx = text.indexOf(q);
  while (idx >= 0) {
    if (idx === 0 || /[\s\-/(]/.test(text[idx - 1])) {
      return true;
    }
    idx = text.indexOf(q, idx + 1);
  }
  return false;
}

function allTokensMatch(text, tokens) {
  return tokens.length > 1 && tokens.every(token => text.includes(token));
}

function scoreField(text, q, alts, tokens) {
  if (!text) return -1;
  if (text === q) return 0;
  if (text.startsWith(q)) return 1;
  if (hasWordPrefix(text, q)) return 2;
  if (text.includes(q)) return 3;
  for (const alt of alts) {
    if (text === alt || text.startsWith(alt) || hasWordPrefix(text, alt)) return 4;
    if (text.includes(alt)) return 5;
  }
  if (allTokensMatch(text, tokens)) return 6;
  return -1;
}

function scoreCommonField(field, qNorm, qCollapsed, altsNorm, tokensNorm) {
  if (!field || !field.norm) return -1;
  const direct = scoreField(field.norm, qNorm, altsNorm, tokensNorm);
  if (direct >= 0 && direct <= 3) return direct;
  if (qCollapsed.length >= 4 && field.collapsed && field.collapsed.includes(qCollapsed)) {
    return field.collapsed === qCollapsed ? 0.25 : 3.5;
  }
  return direct;
}

function buildCommonField(label) {
  const norm = normalizeCommonText(label);
  return {
    raw: label,
    norm,
    collapsed: norm.replace(/\s+/g, '')
  };
}

function normalizeTaxaEntries(source) {
  if (!source) return [];
  if (source instanceof Map) {
    return Array.from(source.values());
  }
  if (Array.isArray(source)) {
    return source;
  }
  if (source.taxa && typeof source.taxa === 'object') {
    return Object.entries(source.taxa).map(([id, entry]) => ({ id, ...entry }));
  }
  if (typeof source === 'object') {
    return Object.entries(source).map(([id, entry]) => ({ id, ...entry }));
  }
  return [];
}

function stripHtml(html) {
  if (!html) return '';
  return String(html)
    .replace(/<\/?(?:p|div|br|li|ul|ol|h[1-6])\b[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&deg;/g, '°')
    .replace(/&ndash;/g, '–')
    .replace(/&mdash;/g, '—')
    .replace(/&times;/g, '×')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeGlossaryEntries(source) {
  if (!source) return [];
  if (Array.isArray(source)) return source;
  if (source.terms instanceof Map) return Array.from(source.terms.values());
  return [];
}

function summarizeGlossaryEntry(entry) {
  const plain = stripHtml(entry.definition);
  if (plain) {
    return plain.length > 100 ? `${plain.slice(0, 99).trimEnd()}…` : plain;
  }
  const firstRelated = Array.isArray(entry.related) ? entry.related[0]?.[1] : null;
  return firstRelated ? `See ${firstRelated}` : null;
}

export function createSearchIndex(raw = {}, taxonSource = null, glossarySource = null) {
  const rootDichTaxa =
    raw.rootDichTaxa && Number.isFinite(raw.rootDichTaxa.total)
      ? {
          total: raw.rootDichTaxa.total,
          byRegion: Array.isArray(raw.rootDichTaxa.byRegion) ? [...raw.rootDichTaxa.byRegion] : []
        }
      : null;

  const multiAccessKeys = (raw.multiAccessKeys || []).map(entry => ({
    id: String(entry.id),
    title: entry.title || String(entry.id),
    entities: Number.isFinite(entry.entities) ? entry.entities : null,
    byRegion: Array.isArray(entry.byRegion) ? [...entry.byRegion] : null,
    aliases: Array.isArray(entry.aliases) ? entry.aliases : [],
    _title: (entry.title || String(entry.id)).toLowerCase(),
    _aliases: (Array.isArray(entry.aliases) ? entry.aliases : []).map(buildCommonField)
  }));

  const dichotomousKeys = (raw.dichotomousKeys || []).map(entry => ({
    id: String(entry.id),
    title: entry.title || `Key ${entry.id}`,
    scope: entry.scope || null,
    taxa: Number.isFinite(entry.taxa) ? entry.taxa : null,
    byRegion: Array.isArray(entry.byRegion) ? [...entry.byRegion] : null,
    aliases: Array.isArray(entry.aliases) ? entry.aliases : [],
    br: Number.isInteger(entry.br) ? entry.br : 0,
    _id: String(entry.id).toLowerCase(),
    _title: (entry.title || `Key ${entry.id}`).toLowerCase(),
    _scope: (entry.scope || '').toLowerCase(),
    _aliases: (Array.isArray(entry.aliases) ? entry.aliases : []).map(buildCommonField)
  }));

  const rawTaxa = taxonSource != null ? normalizeTaxaEntries(taxonSource) : normalizeTaxaEntries(raw.taxa);
  const bioregionCodes = Array.isArray(taxonSource?.bioregionCodes)
    ? [...taxonSource.bioregionCodes]
    : Array.isArray(raw?.bioregionCodes)
      ? [...raw.bioregionCodes]
      : [];
  const bioregionBitByCode = new Map(bioregionCodes.map((code, idx) => [String(code), 1 << idx]));

  const taxa = rawTaxa.map(entry => {
    const vernacular = entry.vernacular || null;
    const vernaculars = Array.isArray(entry.vernaculars) ? entry.vernaculars.filter(Boolean) : [];
    const allCommon = [];
    if (vernacular) allCommon.push(buildCommonField(vernacular));
    for (const alt of vernaculars) {
      allCommon.push(buildCommonField(alt));
    }
    return {
      id: String(entry.id),
      name: entry.name || '',
      vernacular,
      vernaculars,
      rank: entry.rank || null,
      toKey: entry.toKey ? String(entry.toKey) : null,
      keys: Array.isArray(entry.keys) ? entry.keys.map(String) : [],
      br: Number.isInteger(entry.br) ? entry.br : 0,
      _name: (entry.name || '').toLowerCase(),
      _vernacular: (vernacular || '').toLowerCase(),
      _commonFields: allCommon
    };
  });

  const rawGlossary =
    glossarySource != null
      ? normalizeGlossaryEntries(glossarySource)
      : normalizeGlossaryEntries(raw.glossary);
  const glossaryTerms = rawGlossary
    .filter(entry => entry && entry.name)
    .map(entry => ({
      name: String(entry.name),
      preview: summarizeGlossaryEntry(entry),
      _name: String(entry.name).toLowerCase()
    }));

  const multiKeyById = new Map(multiAccessKeys.map(k => [k.id, k]));
  const dichKeyById = new Map(dichotomousKeys.map(k => [k.id, k]));
  const taxonById = new Map(taxa.map(t => [t.id, t]));

  return {
    rootDichTaxa,
    multiAccessKeys,
    dichotomousKeys,
    taxa,
    glossaryTerms,
    bioregionCodes,
    bioregionBitByCode,
    multiKeyById,
    dichKeyById,
    taxonById
  };
}

export function searchUnified(
  index,
  query,
  {
    scope = 'all',
    multiLimit = 5,
    dichLimit = 8,
    taxonLimit = 20,
    glossaryLimit = 8,
    bioregionCode = null,
    bioregionCodes = null
  } = {}
) {
  const activeScope = scope === 'keys' || scope === 'species' ? scope : 'all';
  const includeMulti = activeScope === 'all';
  const includeDich = activeScope === 'all' || activeScope === 'keys';
  const includeTaxa = activeScope === 'all' || activeScope === 'species';
  const includeGlossary = activeScope === 'all';

  const q = normalizeQuery(query);
  if (!index || q.length < 2) {
    return {
      query: q,
      scope: activeScope,
      multiAccessKeys: [],
      dichotomousKeys: [],
      taxa: [],
      glossaryTerms: [],
      totalMatchingDichKeys: 0,
      filteredOutDichKeys: 0,
      totalMatchingTaxa: 0,
      filteredOutTaxa: 0,
      bioregionCode: null,
      bioregionCodes: [],
      total: 0
    };
  }

  const requestedCodes = Array.isArray(bioregionCodes)
    ? bioregionCodes
    : bioregionCode
      ? [bioregionCode]
      : [];
  let filterBit = 0;
  const activeBioregionCodes = [];
  for (const rawCode of requestedCodes) {
    const code = String(rawCode || '').trim();
    const bit = code ? index.bioregionBitByCode?.get(code) || 0 : 0;
    if (bit && (filterBit & bit) === 0) {
      filterBit |= bit;
      activeBioregionCodes.push(code);
    }
  }
  const activeBioregionCode = activeBioregionCodes.length === 1 ? activeBioregionCodes[0] : null;

  const alts = singularVariants(q);
  const tokens = q.split(' ').filter(Boolean);
  const qNorm = normalizeCommonText(q);
  const qCollapsed = collapseCommonText(q);
  const altsNorm = singularVariants(qNorm);
  const tokensNorm = qNorm.split(' ').filter(Boolean);

  function bestCommonScore(fields) {
    let bestScore = -1;
    let bestLabel = null;
    for (const field of fields || []) {
      const s = scoreCommonField(field, qNorm, qCollapsed, altsNorm, tokensNorm);
      if (s >= 0 && (bestScore < 0 || s < bestScore)) {
        bestScore = s;
        bestLabel = field.raw;
      }
    }
    return { score: bestScore, label: bestLabel };
  }

  const multiScored = [];
  if (includeMulti) {
    for (const entry of index.multiAccessKeys) {
      const titleScore = scoreField(entry._title, q, alts, tokens);
      const aliasMatch = bestCommonScore(entry._aliases);
      let score = -1;
      if (titleScore >= 0 && aliasMatch.score >= 0) {
        score = Math.min(titleScore, aliasMatch.score + 0.5);
      } else if (titleScore >= 0) {
        score = titleScore;
      } else if (aliasMatch.score >= 0) {
        score = aliasMatch.score + 0.5;
      }
      if (score >= 0) {
        multiScored.push({ entry, score });
      }
    }
    multiScored.sort((a, b) => a.score - b.score || a.entry.title.localeCompare(b.entry.title));
  }

  const dichScored = [];
  let totalMatchingDichKeys = 0;
  if (includeDich) {
    for (const entry of index.dichotomousKeys) {
      let score = -1;
      if (entry._id === q) {
        score = 0;
      } else {
        const titleScore = scoreField(entry._title, q, alts, tokens);
        const scopeScore = entry._scope ? scoreField(entry._scope, q, alts, tokens) : -1;
        const aliasMatch = bestCommonScore(entry._aliases);
        const candidates = [
          titleScore >= 0 ? titleScore : null,
          scopeScore >= 0 ? scopeScore + 0.5 : null,
          aliasMatch.score >= 0 ? aliasMatch.score + 0.75 : null
        ].filter(v => v != null);
        if (candidates.length) {
          score = Math.min(...candidates);
        }
      }
      if (score >= 0) {
        totalMatchingDichKeys += 1;
        if (!filterBit || !entry.br || (entry.br & filterBit) !== 0) {
          dichScored.push({ entry, score });
        }
      }
    }
    dichScored.sort(
      (a, b) =>
        a.score - b.score ||
        a.entry.title.length - b.entry.title.length ||
        a.entry.title.localeCompare(b.entry.title)
    );
  }

  const taxonScored = [];
  let totalMatchingTaxa = 0;
  if (includeTaxa) {
    for (const entry of index.taxa) {
      const nameScore = scoreField(entry._name, q, alts, tokens);
      const vernMatch = bestCommonScore(entry._commonFields);
      const vernScore = vernMatch.score;
      let score = -1;
      let matchedVernacular = null;
      if (nameScore >= 0 && vernScore >= 0) {
        score = Math.min(nameScore, vernScore + 0.5);
        if (vernScore + 0.5 < nameScore && vernMatch.label && vernMatch.label !== entry.vernacular) {
          matchedVernacular = vernMatch.label;
        }
      } else if (nameScore >= 0) {
        score = nameScore;
      } else if (vernScore >= 0) {
        score = vernScore + 0.5;
        if (vernMatch.label && vernMatch.label !== entry.vernacular) {
          matchedVernacular = vernMatch.label;
        }
      }
      if (score >= 0) {
        totalMatchingTaxa += 1;
        if (!filterBit || (entry.br & filterBit) !== 0) {
          taxonScored.push({
            entry: matchedVernacular ? { ...entry, matchedVernacular } : entry,
            score
          });
        }
      }
    }
    taxonScored.sort((a, b) => a.score - b.score || a.entry.name.localeCompare(b.entry.name));
  }

  const glossaryScored = [];
  if (includeGlossary) {
    for (const entry of index.glossaryTerms || []) {
      const score = scoreField(entry._name, q, alts, tokens);
      if (score >= 0) {
        glossaryScored.push({ entry, score });
      }
    }
    glossaryScored.sort(
      (a, b) =>
        a.score - b.score ||
        a.entry.name.length - b.entry.name.length ||
        a.entry.name.localeCompare(b.entry.name)
    );
  }

  const multiAccessKeys = multiScored.slice(0, multiLimit).map(({ entry }) => entry);
  const dichotomousKeys = dichScored.slice(0, dichLimit).map(({ entry }) => entry);
  const taxa = taxonScored.slice(0, taxonLimit).map(({ entry }) => entry);
  const glossaryTerms = glossaryScored.slice(0, glossaryLimit).map(({ entry }) => entry);
  const filteredOutDichKeys = filterBit ? totalMatchingDichKeys - dichScored.length : 0;
  const filteredOutTaxa = filterBit ? totalMatchingTaxa - taxonScored.length : 0;

  return {
    query: q,
    scope: activeScope,
    multiAccessKeys,
    dichotomousKeys,
    taxa,
    glossaryTerms,
    totalMatchingDichKeys,
    filteredOutDichKeys,
    totalMatchingTaxa,
    filteredOutTaxa,
    bioregionCode: activeBioregionCode,
    bioregionCodes: activeBioregionCodes,
    total: multiAccessKeys.length + dichotomousKeys.length + taxa.length + glossaryTerms.length
  };
}
