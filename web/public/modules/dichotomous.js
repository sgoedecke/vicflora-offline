const START_KEY_DEFAULT = '1903';

function buildIndex(keyData) {
  const leadsByParent = new Map();
  const leadsById = new Map();
  const items = new Map();

  (keyData.leads || []).forEach(lead => {
    leadsById.set(String(lead.id), lead);
    if (!leadsByParent.has(lead.parent)) {
      leadsByParent.set(lead.parent, []);
    }
    leadsByParent.get(lead.parent).push(lead);
  });

  (keyData.items || []).forEach(item => {
    items.set(item.id, item);
  });

  return { leadsByParent, leadsById, items };
}

function keyContextFromData(keyId, keyData) {
  const root = keyData?.root;
  if (!root) {
    throw new Error(`Key ${keyId} missing root`);
  }
  const { leadsByParent, leadsById, items } = buildIndex(keyData);
  return {
    keyId,
    keyTitle: keyData.title || `Key ${keyId}`,
    taxonomicScope: keyData.scope?.name || null,
    root,
    leadsByParent,
    leadsById,
    items,
    raw: keyData
  };
}

const LINK_THROUGH = '[link through]';

// KeyBase models single-member groups (e.g. a family with one genus) as a lead
// ending at the group, with one "[link through]" child pointing at the member.
function linkThroughItem(context, lead) {
  const children = context.leadsByParent.get(lead.id) || [];
  const link = children.find(child => child.text === LINK_THROUGH && child.item);
  return link ? context.items.get(link.item) || null : null;
}

// Couplets are numbered depth-first, as in printed bracketed keys: the first
// lead's branch is fully numbered before the second lead's.
// When a taxon filter is active on the navigator, leads with zero reachable
// taxa are pruned and single-choice non-terminal branches are collapsed so all
// remaining jumps stay valid.
function buildBracketedKey(context, navigator = null) {
  const couplets = [];
  const numberByNode = new Map();
  const hasFilter = Boolean(navigator?.filterFn);

  const isCouplet = nodeId =>
    (context.leadsByParent.get(nodeId) || []).some(lead => lead.text !== LINK_THROUGH);

  const visit = (nodeId, parentNumber) => {
    const rawLeads = (context.leadsByParent.get(nodeId) || []).filter(
      lead => lead.text !== LINK_THROUGH
    );
    const activeLeads = hasFilter
      ? rawLeads.filter(lead => navigator.isLeadPresent(context, lead))
      : rawLeads;
    if (!activeLeads.length) return null;

    const number = couplets.length + 1;
    numberByNode.set(nodeId, number);
    const couplet = { number, parentNumber, nodeId, leads: [] };
    couplets.push(couplet);

    for (const lead of activeLeads) {
      const item = lead.item ? context.items.get(lead.item) || null : null;
      const entry = { leadId: lead.id, text: lead.text, item, via: null, goto: null };
      if (item) {
        entry.via = linkThroughItem(context, lead);
      } else if (isCouplet(lead.id)) {
        const targetNodeId = hasFilter
          ? navigator.resolveAutoSkipNode(context, lead.id)
          : lead.id;
        const childNum = visit(targetNodeId, number);
        entry.goto = childNum;
      }
      couplet.leads.push(entry);
    }
    return number;
  };

  const startNodeId = hasFilter
    ? navigator.resolveAutoSkipNode(context, context.root)
    : context.root;
  visit(startNodeId, null);
  return { couplets, numberByNode };
}

export class DichotomousNavigator {
  constructor(keysById, startKeyId = START_KEY_DEFAULT) {
    this.keys = keysById;
    this.startKeyId = startKeyId;
    this.stack = [];
    this.filterFn = null;
    this.filterKey = null;
    this._contextCache = new Map();
    this._keyReachCache = new Map();
    this._nodeReachCache = new Map();
    this._keyTaxaCache = new Map();
    this._nodeTaxaCache = new Map();
    this.reset();
  }

  setTaxonFilter(filterFn = null, filterKey = null) {
    const nextFn = typeof filterFn === 'function' ? filterFn : null;
    const nextKey = nextFn ? String(filterKey ?? 'custom') : null;
    if (this.filterFn === nextFn && this.filterKey === nextKey) return;
    this.filterFn = nextFn;
    this.filterKey = nextKey;
    this._keyReachCache.clear();
    this._nodeReachCache.clear();
    this._keyTaxaCache.clear();
    this._nodeTaxaCache.clear();
  }

  getContext(keyId) {
    const id = String(keyId);
    let ctx = this._contextCache.get(id);
    if (!ctx) {
      ctx = this.loadKey(id);
      this._contextCache.set(id, ctx);
    }
    return ctx;
  }

  isKeyPresent(keyId, visiting = new Set()) {
    if (!this.filterFn) return true;
    const id = String(keyId);
    if (this._keyReachCache.has(id)) return this._keyReachCache.get(id);
    if (visiting.has(id)) return false;
    if (!this.keys[id]) return true;

    visiting.add(id);
    const context = this.getContext(id);
    const present = this.isNodePresent(context, context.root, visiting);
    visiting.delete(id);

    if (visiting.size === 0 || present) {
      this._keyReachCache.set(id, present);
    }
    return present;
  }

  isLeadPresent(context, lead, visiting = new Set()) {
    if (!this.filterFn) return true;
    if (!lead || lead.text === LINK_THROUGH) return false;
    const item = lead.item ? context.items.get(lead.item) : null;
    if (item) {
      const via = linkThroughItem(context, lead);
      const targetKey = item.toKey || via?.toKey;
      if (targetKey != null) {
        return this.isKeyPresent(String(targetKey), visiting);
      }
      const taxonId = via?.taxonId || item.taxonId;
      if (!taxonId) return true;
      return Boolean(this.filterFn(taxonId));
    }
    return this.isNodePresent(context, lead.id, visiting);
  }

  isNodePresent(context, nodeId, visiting = new Set()) {
    if (!this.filterFn) return true;
    const cacheKey = `${context.keyId}:${nodeId}`;
    if (this._nodeReachCache.has(cacheKey)) return this._nodeReachCache.get(cacheKey);
    const children = context.leadsByParent.get(nodeId) || [];
    let present = false;
    for (const child of children) {
      if (child.text === LINK_THROUGH) continue;
      if (this.isLeadPresent(context, child, visiting)) {
        present = true;
        break;
      }
    }
    if (visiting.size === 0 || present) {
      this._nodeReachCache.set(cacheKey, present);
    }
    return present;
  }

  getKeyTaxaSet(keyId, visiting = new Set()) {
    const id = String(keyId);
    if (this._keyTaxaCache.has(id)) return this._keyTaxaCache.get(id);
    if (visiting.has(id) || !this.keys[id]) return new Set();

    visiting.add(id);
    const context = this.getContext(id);
    const taxa = this.getNodeTaxaSet(context, context.root, visiting);
    visiting.delete(id);

    if (visiting.size === 0) {
      this._keyTaxaCache.set(id, taxa);
    }
    return taxa;
  }

  getLeadTaxaSet(context, lead, visiting = new Set()) {
    if (!lead || lead.text === LINK_THROUGH) return new Set();
    const item = lead.item ? context.items.get(lead.item) : null;
    if (item) {
      const via = linkThroughItem(context, lead);
      const targetKey = item.toKey || via?.toKey;
      if (targetKey != null && this.keys[String(targetKey)]) {
        return this.getKeyTaxaSet(String(targetKey), visiting);
      }
      const taxonId = via?.taxonId || item.taxonId;
      if (taxonId) {
        if (this.filterFn && !this.filterFn(taxonId)) return new Set();
        return new Set([taxonId]);
      }
      const fallbackKey = `name:${String(via?.name || item.name || item.id).trim().toLowerCase()}`;
      return new Set([fallbackKey]);
    }
    return this.getNodeTaxaSet(context, lead.id, visiting);
  }

  getNodeTaxaSet(context, nodeId, visiting = new Set()) {
    const cacheKey = `${context.keyId}:${nodeId}`;
    if (this._nodeTaxaCache.has(cacheKey)) return this._nodeTaxaCache.get(cacheKey);
    const taxa = new Set();
    for (const child of context.leadsByParent.get(nodeId) || []) {
      if (child.text === LINK_THROUGH) continue;
      for (const taxonKey of this.getLeadTaxaSet(context, child, visiting)) {
        taxa.add(taxonKey);
      }
    }
    if (visiting.size === 0) {
      this._nodeTaxaCache.set(cacheKey, taxa);
    }
    return taxa;
  }

  getKeyTaxaCount(keyId = this.currentKeyId) {
    return this.getKeyTaxaSet(keyId).size;
  }

  getNodeOptions(context, nodeId, { applyFilter = true, includeCounts = false } = {}) {
    const raw = (context.leadsByParent.get(nodeId) || []).filter(
      lead => lead.text !== LINK_THROUGH
    );
    const leads = applyFilter && this.filterFn
      ? raw.filter(lead => this.isLeadPresent(context, lead))
      : raw;
    return leads.map(option => {
      const item = option.item ? context.items.get(option.item) : null;
      const via = item ? linkThroughItem(context, option) : null;
      const out = {
        lead: option,
        item,
        via,
        hasLink: Boolean(item?.toKey || via?.toKey)
      };
      if (includeCounts) {
        out.taxaCount = this.getLeadTaxaSet(context, option).size;
      }
      return out;
    });
  }

  isAutoSkippableNode(context, nodeId) {
    if (!this.filterFn) return false;
    const opts = this.getNodeOptions(context, nodeId, { applyFilter: true });
    return opts.length === 1 && !opts[0].item;
  }

  resolveAutoSkipNode(context, startNodeId) {
    if (!this.filterFn) return startNodeId;
    let nodeId = startNodeId;
    const seen = new Set([nodeId]);
    while (true) {
      const opts = this.getNodeOptions(context, nodeId, { applyFilter: true });
      if (opts.length !== 1 || opts[0].item) break;
      const nextId = opts[0].lead.id;
      if (seen.has(nextId)) break;
      seen.add(nextId);
      nodeId = nextId;
    }
    return nodeId;
  }

  resolveNextLeadId(leadId) {
    const state = this.currentState();
    return this.resolveAutoSkipNode(state.context, leadId);
  }

  reset() {
    this.stack = [];
    const start = this.getContext(this.startKeyId);
    this.pushState(start);
  }

  loadKey(keyId) {
    const raw = this.keys[keyId];
    if (!raw) {
      throw new Error(`Key ${keyId} not found in dataset`);
    }
    return keyContextFromData(keyId, raw);
  }

  pushState(context) {
    const initialLeadId = this.resolveAutoSkipNode(context, context.root);
    this.stack.push({
      context,
      currentLeadId: initialLeadId,
      history: []
    });
  }

  currentState() {
    return this.stack[this.stack.length - 1];
  }

  get currentKeyId() {
    return this.currentState().context.keyId;
  }

  get rootNodeId() {
    return this.currentState().context.root;
  }

  get effectiveRootNodeId() {
    const { context } = this.currentState();
    return this.resolveAutoSkipNode(context, context.root);
  }

  get currentNodeId() {
    return this.currentState().currentLeadId;
  }

  getOptions() {
    const state = this.currentState();
    return this.getNodeOptions(state.context, state.currentLeadId, {
      applyFilter: true,
      includeCounts: true
    });
  }

  getUnfilteredOptionsCount() {
    const state = this.currentState();
    return this.getNodeOptions(state.context, state.currentLeadId, { applyFilter: false }).length;
  }

  getHeader() {
    const state = this.currentState();
    return {
      keyId: state.context.keyId,
      keyTitle: state.context.keyTitle,
      scope: state.context.taxonomicScope,
      depth: this.stack.length,
      currentLeadId: state.currentLeadId,
      rootNodeId: state.context.root,
      step: state.history.length + 1
    };
  }

  // Navigate directly to a lead node within the current key (for URL deep links),
  // reconstructing the ancestor path from root so Back and Bracketed views work.
  goToLead(leadId) {
    const state = this.currentState();
    const { context } = state;
    const rootStr = String(context.root);
    const targetStr = leadId ? String(leadId) : rootStr;
    let resolvedNodeId;
    if (targetStr === rootStr) {
      resolvedNodeId = this.resolveAutoSkipNode(context, context.root);
      state.currentLeadId = resolvedNodeId;
      state.history = [];
      return true;
    }
    const targetLead = context.leadsById.get(targetStr);
    if (!targetLead || !context.leadsByParent.has(targetLead.id)) {
      return false;
    }

    resolvedNodeId = this.resolveAutoSkipNode(context, targetLead.id);
    const resolvedLead = String(resolvedNodeId) === rootStr
      ? null
      : context.leadsById.get(String(resolvedNodeId));

    const rawAncestors = [];
    if (resolvedLead) {
      const seen = new Set([String(resolvedLead.id)]);
      let cursor = resolvedLead;
      while (cursor && String(cursor.parent) !== rootStr) {
        const parentStr = String(cursor.parent);
        if (seen.has(parentStr)) return false;
        seen.add(parentStr);
        const parentLead = context.leadsById.get(parentStr);
        if (!parentLead) return false;
        rawAncestors.push(parentLead.id);
        cursor = parentLead;
      }
      rawAncestors.push(context.root);
      rawAncestors.reverse();
    }

    const visibleHistory = this.filterFn
      ? rawAncestors.filter(ancestorId => !this.isAutoSkippableNode(context, ancestorId))
      : rawAncestors;

    state.currentLeadId = resolvedNodeId;
    state.history = visibleHistory;
    return true;
  }

  getParentLeadId() {
    const state = this.currentState();
    if (state.history.length) {
      return state.history[state.history.length - 1];
    }
    return null;
  }

  chooseOption(index) {
    const options = this.getOptions();
    const choice = options[index];
    if (!choice) {
      throw new Error('Invalid option index');
    }

    const state = this.currentState();
    const { lead, item, via } = choice;

    if (item) {
      const target = item.toKey ? item : via?.toKey ? via : null;
      if (target) {
        this.openKey(String(target.toKey));
        return {
          type: 'key-transition',
          item: target
        };
      }
      return {
        type: 'result',
        item,
        via
      };
    }

    state.history.push(state.currentLeadId);
    state.currentLeadId = this.resolveAutoSkipNode(state.context, lead.id);
    return {
      type: 'continue'
    };
  }

  openKey(keyId) {
    this.pushState(this.getContext(String(keyId)));
  }

  hasLinkedKey(keyId) {
    const target = String(keyId);
    for (const item of this.currentState().context.items.values()) {
      if (item?.toKey != null && String(item.toKey) === target) {
        return true;
      }
    }
    return false;
  }

  // Synchronize the key stack with a hash-route keyId: keep the stack on same key,
  // unwind back to an ancestor on Back, push when following a linked key, and start
  // a fresh stack for direct/search/unrelated jumps.
  navigateToKey(keyId, { resetStack = false } = {}) {
    const id = String(keyId);
    if (resetStack) {
      this.startKeyId = id;
      this.reset();
      return;
    }
    if (this.currentKeyId === id) {
      return;
    }
    for (let i = this.stack.length - 1; i >= 0; i -= 1) {
      if (this.stack[i].context.keyId === id) {
        this.stack.length = i + 1;
        return;
      }
    }
    if (this.hasLinkedKey(id)) {
      this.openKey(id);
      return;
    }
    this.startKeyId = id;
    this.reset();
  }

  resetCurrentKey() {
    const state = this.currentState();
    state.currentLeadId = this.resolveAutoSkipNode(state.context, state.context.root);
    state.history = [];
  }

  // Leave the current sub-key, ignoring any step-by-step history within it.
  exitKey() {
    if (this.stack.length > 1) {
      this.stack.pop();
      return true;
    }
    return false;
  }

  getBracketed() {
    const { context, currentLeadId, history } = this.currentState();
    return {
      ...buildBracketedKey(context, this),
      currentNodeId: currentLeadId,
      pathNodeIds: [...history]
    };
  }

  back() {
    const state = this.currentState();
    if (state.history.length) {
      state.currentLeadId = state.history.pop();
      return true;
    }
    if (this.stack.length > 1) {
      this.stack.pop();
      return true;
    }
    return false;
  }

  findItem(itemId) {
    return this.currentState().context.items.get(itemId) || null;
  }

  serialize() {
    return {
      startKeyId: this.startKeyId,
      stack: this.stack.map(state => ({
        keyId: state.context.keyId,
        currentLeadId: state.currentLeadId,
        history: [...state.history]
      }))
    };
  }

  // Throws if the saved state refers to keys that are no longer bundled.
  restore(saved) {
    if (!saved?.stack?.length) {
      throw new Error('No saved dichotomous state');
    }
    this.stack = saved.stack.map(entry => ({
      context: this.loadKey(String(entry.keyId)),
      currentLeadId: entry.currentLeadId,
      history: Array.isArray(entry.history) ? [...entry.history] : []
    }));
  }
}

export function createNavigatorFromData(rawKeys, startKeyId = START_KEY_DEFAULT) {
  return new DichotomousNavigator(rawKeys, startKeyId);
}

// Returns the build-time deduplicated searchable key list from a compiled
// dichotomous bundle, with a simple fallback for synthetic key maps in tests.
export function listSearchableKeys(bundleOrKeys) {
  if (Array.isArray(bundleOrKeys?.searchableKeys)) {
    return bundleOrKeys.searchableKeys.map(({ id, title }) => ({ id, title }));
  }

  const keys = bundleOrKeys?.keys || bundleOrKeys || {};
  const linked = new Set();
  for (const key of Object.values(keys)) {
    for (const item of key.items || []) {
      if (item?.toKey) linked.add(String(item.toKey));
    }
  }

  const byTitle = new Map();
  for (const [id, key] of Object.entries(keys)) {
    const title = key.title || `Key ${id}`;
    const candidate = { id, title, linked: linked.has(id) };
    const current = byTitle.get(title);
    if (!current || (candidate.linked && !current.linked)) {
      byTitle.set(title, candidate);
    }
  }

  return [...byTitle.values()]
    .map(({ id, title }) => ({ id, title }))
    .sort((a, b) => a.title.localeCompare(b.title));
}
