import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'web', 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.bin': 'application/octet-stream'
};

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_BIN,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ].filter(Boolean);
  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }
  throw new Error('Could not find Chrome/Chromium binary (set CHROME_BIN to override)');
}

function startStaticServer(rootDir) {
  const overrides = new Map();
  const requests = [];

  const server = http.createServer((req, res) => {
    const urlObj = new URL(req.url, 'http://127.0.0.1');
    const pathname = decodeURIComponent(urlObj.pathname);
    requests.push({ method: req.method, path: pathname, query: urlObj.search });

    if (overrides.has(pathname)) {
      const { body, contentType } = overrides.get(pathname);
      res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-store' });
      res.end(body);
      return;
    }

    const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const filePath = path.resolve(rootDir, rel);
    if (!filePath.startsWith(rootDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    fs.createReadStream(filePath).pipe(res);
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        origin: `http://127.0.0.1:${port}`,
        requests,
        overrides,
        close: () => new Promise(r => server.close(r))
      });
    });
  });
}

async function launchChrome(chromeBin) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vicflora-chrome-e2e-'));
  const proc = spawn(
    chromeBin,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      'about:blank'
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );

  const wsBrowserUrl = await new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => reject(new Error(`Chrome startup timed out:\n${stderr}`)), 15000);
    proc.stderr.on('data', chunk => {
      stderr += chunk.toString('utf8');
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    proc.on('exit', code => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (${code}):\n${stderr}`));
    });
  });

  const port = new URL(wsBrowserUrl).port;
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const pageTarget = targets.find(t => t.type === 'page') || targets[0];
  if (!pageTarget?.webSocketDebuggerUrl) {
    throw new Error('Failed to locate initial Chrome page target');
  }

  return {
    wsUrl: pageTarget.webSocketDebuggerUrl,
    close: async () => {
      proc.kill('SIGTERM');
      await new Promise(r => proc.once('exit', r));
      fs.rmSync(userDataDir, { recursive: true, force: true });
    }
  };
}

class CDPClient {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    ws.addEventListener('message', event => {
      const msg = JSON.parse(event.data);
      if (msg.id) {
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        if (msg.error) entry.reject(new Error(`${msg.error.message} (${msg.error.code})`));
        else entry.resolve(msg.result);
      } else if (msg.method) {
        for (const fn of this.listeners.get(msg.method) || []) fn(msg.params);
      }
    });
  }

  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    return new CDPClient(ws);
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression: `(async () => { return (${expression}); })()`,
      awaitPromise: true,
      returnByValue: true
    });
    if (res.exceptionDetails) {
      const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text;
      throw new Error(`Page evaluation error: ${desc}`);
    }
    return res.result?.value;
  }

  close() {
    this.ws.close();
  }
}

async function waitFor(fn, { timeoutMs = 60000, intervalMs = 150, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastValue;
  while (Date.now() < deadline) {
    lastValue = await fn();
    if (lastValue) return lastValue;
    await new Promise(r => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label} (last=${JSON.stringify(lastValue)})`);
}

function pickRichSpecies() {
  const idxPath = path.join(PUBLIC_DIR, 'data', 'photos', 'index.json');
  const speciesIndexPath = path.join(PUBLIC_DIR, 'data', 'species-index.json');
  const descPath = path.join(PUBLIC_DIR, 'data', 'descriptions.json');
  const idx = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
  const speciesIndex = JSON.parse(fs.readFileSync(speciesIndexPath, 'utf8')).taxa;
  const desc = JSON.parse(fs.readFileSync(descPath, 'utf8')).taxa;
  for (const [taxonId, items] of Object.entries(idx.media || {})) {
    if (!Array.isArray(items) || items.length < 2) continue;
    const photo = items.find(item => item.kind !== 'drawing');
    const drawing = items.find(item => item.kind === 'drawing');
    const meta = speciesIndex[taxonId];
    const entry = desc[taxonId];
    if (photo && drawing && meta?.name && entry?.html && entry?.bioregions) {
      return { taxonId, name: meta.name, shardIndex: photo.shard, expectedShards: idx.shards.length };
    }
  }
  throw new Error('Could not find a species with photo, drawing, description, and bioregions');
}

async function run() {
  const manifestPath = path.join(PUBLIC_DIR, 'data', 'manifest.json');
  const photosIndexPath = path.join(PUBLIC_DIR, 'data', 'photos', 'index.json');
  assert.ok(fs.existsSync(manifestPath), 'Run `npm run build:web` before running E2E tests');
  assert.ok(fs.existsSync(photosIndexPath), 'Missing web/public/data/photos/index.json');

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const richSpecies = pickRichSpecies();
  const chromeBin = findChromeBinary();
  const server = await startStaticServer(PUBLIC_DIR);
  const chrome = await launchChrome(chromeBin);
  const cdp = await CDPClient.connect(chrome.wsUrl);

  const pageErrors = [];
  const sameOriginFailures = [];
  let offlinePhase = false;

  try {
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');

    // Spy on navigator.geolocation to verify GPS is NEVER requested automatically.
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        window.__geoCallCount = 0;
        if (navigator.geolocation) {
          const orig = navigator.geolocation.getCurrentPosition.bind(navigator.geolocation);
          navigator.geolocation.getCurrentPosition = (...args) => {
            window.__geoCallCount += 1;
            return orig(...args);
          };
        }
      })();`
    });

    cdp.on('Runtime.exceptionThrown', params => {
      pageErrors.push(params.exceptionDetails?.exception?.description || params.exceptionDetails?.text || 'exception');
    });
    cdp.on('Network.loadingFailed', params => {
      if (offlinePhase && params.type !== 'Other') {
        sameOriginFailures.push(params);
      }
    });

    const t0 = Date.now();
    console.log(`1. Loading ${server.origin}/ in headless Chrome...`);
    await cdp.send('Page.navigate', { url: `${server.origin}/` });

    // Wait for SW registration, app shell, all 5 data bundles, and all photo shards in Cache Storage.
    const cacheSummary = await waitFor(
      () =>
        cdp.eval(`(async () => {
          const reg = await navigator.serviceWorker.getRegistration();
          const swActive = Boolean(reg?.active && navigator.serviceWorker.controller);
          const names = await caches.keys();
          const shellName = names.find(n => n.startsWith('vicflora-shell-'));
          const shellKeys = shellName ? (await (await caches.open(shellName)).keys()).length : 0;
          const dataKeys = names.includes('vicflora-data') ? (await (await caches.open('vicflora-data')).keys()).length : 0;
          const photoKeys = names.includes('vicflora-photos') ? (await (await caches.open('vicflora-photos')).keys()).length : 0;
          const version = document.getElementById('app-version')?.textContent?.trim() || '';
          if (!swActive || dataKeys < ${manifest.data.length} || photoKeys < ${richSpecies.expectedShards + 1}) return null;
          return { shellName, shellKeys, dataKeys, photoKeys, version };
        })()`),
      { timeoutMs: 90000, label: 'SW + data + photo shards cached' }
    );

    assert.equal(cacheSummary.shellName, `vicflora-shell-${manifest.shellHash}`);
    assert.equal(cacheSummary.version, `v${manifest.shellHash.slice(0, 7)}`);
    assert.equal(cacheSummary.dataKeys, manifest.data.length);
    assert.equal(cacheSummary.photoKeys, richSpecies.expectedShards + 1);

    // Verify shell cache contains ONLY app shell files (no 30 MB JSON data bundles).
    const shellUrls = await cdp.eval(`(async () => {
      const c = await caches.open('vicflora-shell-${manifest.shellHash}');
      return (await c.keys()).map(k => new URL(k.url).pathname);
    })()`);
    assert.ok(!shellUrls.some(p => p.startsWith('/data/')), `Shell cache must not contain /data/*: ${shellUrls}`);

    // Verify legacy IndexedDB database is NOT created.
    const idbNames = await cdp.eval(`(async () => (await indexedDB.databases()).map(d => d.name))()`);
    assert.ok(!idbNames.includes('vicflora-photos-v1'), `Legacy IDB should not exist: ${idbNames}`);
    console.log(
      `   Cached shell (${cacheSummary.shellKeys} files), data (${cacheSummary.dataKeys} bundles), photos (${cacheSummary.photoKeys - 1} shards + index) in ${((Date.now() - t0) / 1000).toFixed(1)}s`
    );

    // 2. Clear HTTP cache, go completely offline, and reload through the Service Worker.
    // Note: ignoreCache:true in CDP is Shift+Reload, which bypasses the Service Worker per spec.
    // Clearing the browser HTTP cache first guarantees every asset is served from Cache Storage.
    console.log('2. Clearing HTTP cache, switching Chrome offline, and reloading...');
    await cdp.send('Network.clearBrowserCache');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0
    });
    const requestsBeforeOffline = server.requests.length;
    offlinePhase = true;

    const loaded = new Promise(resolve => cdp.on('Page.loadEventFired', resolve));
    await cdp.send('Page.reload', { ignoreCache: false });
    await loaded;

    const offlineBoot = await waitFor(
      () =>
        cdp.eval(`(() => {
          const homeVisible = document.getElementById('view-home')?.classList.contains('visible');
          const multiCards = document.querySelectorAll('#home-multi-list .quick-key-card').length;
          const ver = document.getElementById('app-version')?.textContent?.trim() || '';
          return homeVisible && multiCards > 0 && ver ? { multiCards, ver, onLine: navigator.onLine } : null;
        })()`),
      { timeoutMs: 15000, label: 'offline hard-reload boot' }
    );
    assert.equal(offlineBoot.onLine, false);
    assert.equal(offlineBoot.ver, `v${manifest.shellHash.slice(0, 7)}`);
    const homeSubtitleDisplay = await cdp.eval(`getComputedStyle(document.querySelector('.header-subtitle')).display`);
    assert.notEqual(homeSubtitleDisplay, 'none', 'Expected header subtitle to be visible on home page');
    console.log(`   Offline hard reload booted cleanly (${offlineBoot.ver}, ${offlineBoot.multiCards} multi-access quick-start cards).`);

    // 3. Check redesigned Home buttons (Search dichotomous keys, Search species, Multi-access keys) + filtered search + dichotomous walk.
    console.log('3. Checking Home counts, filtered dichotomous/species search, and walking dichotomous key offline...');
    const homeCountsStatewide = await waitFor(
      () =>
        cdp.eval(`(() => {
          const dichCount = document.getElementById('home-dich-count')?.textContent?.trim() || '';
          const speciesCount = document.getElementById('home-species-count')?.textContent?.trim() || '';
          const multiCounts = Array.from(document.querySelectorAll('#home-multi-list .quick-key-card')).map(card => ({
            title: card.querySelector('strong')?.textContent?.trim() || '',
            count: card.querySelector('.quick-key-count')?.textContent?.trim() || ''
          }));
          const acacia = multiCounts.find(c => /acacia/i.test(c.title));
          return dichCount && speciesCount && acacia?.count
            ? { dichCount, speciesCount, acaciaCount: acacia.count, totalCards: multiCounts.length }
            : null;
        })()`),
      { timeoutMs: 5000, label: 'Home button counts and multi-access cards' }
    );
    assert.match(homeCountsStatewide.dichCount, /\bkeys$/);
    assert.match(homeCountsStatewide.speciesCount, /\btaxa$/);
    assert.equal(homeCountsStatewide.acaciaCount, '146 taxa');

    // Click "Search species" -> enters species-filtered search; typing "Acacia" returns only Taxa & Species.
    await cdp.eval(`document.getElementById('home-search-species-btn').click()`);
    await waitFor(
      () =>
        cdp.eval(`window.location.hash === '#/species' && document.body.classList.contains('is-searching')`),
      { timeoutMs: 5000, label: 'Search species filtered view' }
    );
    await cdp.eval(`(() => {
      const input = document.getElementById('unified-search');
      input.value = 'Acacia';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    const speciesOnlyCheck = await waitFor(
      () =>
        cdp.eval(`(() => {
          const box = document.getElementById('unified-search-results');
          const taxa = box?.querySelectorAll('a.search-result-item[href^="#/taxon/"]').length || 0;
          const keys = box?.querySelectorAll('a.search-result-item[href^="#/key/"]').length || 0;
          const multi = box?.querySelectorAll('a.search-result-item[href^="#/multi/"]').length || 0;
          return taxa > 0 ? { taxa, keys, multi } : null;
        })()`),
      { timeoutMs: 5000, label: 'species-filtered Acacia search' }
    );
    assert.equal(speciesOnlyCheck.keys, 0, 'Species-filtered search must not include dichotomous keys');
    assert.equal(speciesOnlyCheck.multi, 0, 'Species-filtered search must not include multi-access keys');
    await cdp.eval(`document.getElementById('unified-search-cancel').click()`);
    await waitFor(
      () => cdp.eval(`document.getElementById('view-home')?.classList.contains('visible') && !document.body.classList.contains('is-searching')`),
      { timeoutMs: 5000, label: 'returned to Home from species search' }
    );

    // Click "Search dichotomous keys" -> enters keys-filtered search; typing "Acacia" returns only dichotomous keys; clearing shows Main groups (1903).
    await cdp.eval(`document.getElementById('home-search-keys-btn').click()`);
    await waitFor(
      () =>
        cdp.eval(`window.location.hash === '#/keys' && document.querySelectorAll('#unified-search-results a.search-result-item[href="#/key/1903"]').length === 1`),
      { timeoutMs: 5000, label: 'Search dichotomous keys initial browse list with Key 1903' }
    );
    await cdp.eval(`(() => {
      const input = document.getElementById('unified-search');
      input.value = 'Acacia';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    const keysOnlyCheck = await waitFor(
      () =>
        cdp.eval(`(() => {
          const box = document.getElementById('unified-search-results');
          const taxa = box?.querySelectorAll('a.search-result-item[href^="#/taxon/"]').length || 0;
          const keys = box?.querySelectorAll('a.search-result-item[href^="#/key/"]').length || 0;
          const multi = box?.querySelectorAll('a.search-result-item[href^="#/multi/"]').length || 0;
          return keys > 0 ? { taxa, keys, multi } : null;
        })()`),
      { timeoutMs: 5000, label: 'dichotomous-keys-filtered Acacia search' }
    );
    assert.equal(keysOnlyCheck.taxa, 0, 'Dichotomous-key-filtered search must not include taxa');
    assert.equal(keysOnlyCheck.multi, 0, 'Dichotomous-key-filtered search must not include multi-access keys');

    await cdp.eval(`document.getElementById('unified-search-clear').click()`);
    await waitFor(
      () =>
        cdp.eval(`window.location.hash === '#/keys' && document.querySelectorAll('#unified-search-results a.search-result-item[href="#/key/1903"]').length === 1`),
      { timeoutMs: 5000, label: 'clearing dichotomous key search restores browse list' }
    );
    await cdp.eval(`document.querySelector('#unified-search-results a.search-result-item[href="#/key/1903"]').click()`);
    await waitFor(
      () => cdp.eval(`document.querySelectorAll('#dichotomous-options > button[data-index]').length > 0`),
      { timeoutMs: 10000, label: 'dichotomous root options' }
    );
    const rootOptionCounts = await cdp.eval(`Array.from(document.querySelectorAll('#dichotomous-options > button[data-index] .dich-option-count')).map(el => el.textContent.trim())`);
    assert.ok(rootOptionCounts.length >= 2 && rootOptionCounts.every(t => /^\d[\d,]* tax(?:on|a)$/.test(t)), `Expected corner taxon counts on dichotomous options, got ${JSON.stringify(rootOptionCounts)}`);
    const rootHeader = await cdp.eval(`(() => {
      const header = document.getElementById('dichotomous-header');
      return !header?.hidden
        ? {
            title: header.querySelector('strong')?.textContent?.trim() || '',
            depth: header.querySelector('.dich-depth')?.textContent?.trim() || ''
          }
        : { title: '', depth: '' };
    })()`);
    assert.equal(rootHeader.title, 'Main groups of plants in Victoria');
    assert.equal(rootHeader.depth, 'Depth 1 · Step 1');
    let linkedTitle = null;
    let linkedDepth = null;
    let sawHigherStepInRoot = false;
    for (let step = 0; step < 15; step += 1) {
      const state = await cdp.eval(`(() => {
        const hash = window.location.hash;
        const header = document.getElementById('dichotomous-header');
        const title = !header?.hidden ? (header.querySelector('strong')?.textContent?.trim() || '') : '';
        if (title && !hash.startsWith('#/key/1903')) return { transitioned: true, title };
        const btns = Array.from(document.querySelectorAll('#dichotomous-options > button[data-index]'));
        const linkedBtn = btns.find(b => b.textContent.includes('(see key'));
        const seedBtn = ${step === 0 ? "btns.find(b => /reproducing by seeds/i.test(b.textContent))" : 'null'};
        const branchBtn = btns.find(b => !b.querySelector('.dich-option-item'));
        const target = linkedBtn || seedBtn || branchBtn || btns[0];
        if (target) {
          target.click();
          return { transitioned: false, clicked: target.textContent.trim() };
        }
        return { transitioned: false, done: true };
      })()`);
      await new Promise(r => setTimeout(r, 40));
      const check = await cdp.eval(`(() => {
        const hash = window.location.hash;
        const header = document.getElementById('dichotomous-header');
        const title = !header?.hidden ? (header.querySelector('strong')?.textContent?.trim() || '') : '';
        const depth = !header?.hidden ? (header.querySelector('.dich-depth')?.textContent?.trim() || '') : '';
        return { hash, title, depth };
      })()`);
      if (check.hash.startsWith('#/key/1903') && /^Depth 1 · Step [2-9]/.test(check.depth)) {
        sawHigherStepInRoot = true;
      }
      if (check.title && !check.hash.startsWith('#/key/1903')) {
        linkedTitle = check.title;
        linkedDepth = check.depth;
        break;
      }
      if (state.done) break;
    }
    assert.ok(sawHigherStepInRoot, 'Expected step counter to advance inside Key 1903');
    assert.ok(linkedTitle, 'Expected dichotomous walk to transition into a linked key');
    assert.equal(linkedDepth, 'Depth 2 · Step 1');

    // Toggle Bracketed view and verify couplets + depth render, then Back and Restart.
    await cdp.eval(`document.querySelector('[data-dich-mode="bracketed"]').click()`);
    const bracketedCount = await waitFor(
      () => cdp.eval(`document.querySelectorAll('#dichotomous-bracketed li').length`),
      { timeoutMs: 5000, label: 'bracketed view couplets' }
    );
    assert.ok(bracketedCount > 0);
    const bracketedDepth = await cdp.eval(
      `document.querySelector('#dichotomous-header .dich-depth')?.textContent?.trim() || ''`
    );
    assert.equal(bracketedDepth, 'Depth 2');
    await cdp.eval(`document.querySelector('[data-dich-mode="interactive"]').click()`);
    await cdp.eval(`document.getElementById('dichotomous-restart').click()`);
    const restartedDepth = await cdp.eval(
      `document.querySelector('#dichotomous-header .dich-depth')?.textContent?.trim() || ''`
    );
    assert.equal(restartedDepth, 'Depth 2 · Step 1');
    await cdp.eval(`document.getElementById('dichotomous-back').click()`);
    const backDepth = await waitFor(
      () =>
        cdp.eval(`(() => {
          const d = document.querySelector('#dichotomous-header .dich-depth')?.textContent?.trim() || '';
          return d.startsWith('Depth 1 · Step ') ? d : null;
        })()`),
      { timeoutMs: 5000, label: 'depth unwind on Back to parent key' }
    );
    assert.match(backDepth, /^Depth 1 · Step \d+$/);
    console.log(`   Linked key transition OK ("Key 1903" -> "${linkedTitle.split('\n')[0]}", ${linkedDepth}), bracketed (${bracketedCount} rows, ${bracketedDepth}), back (${backDepth}) & restart OK.`);

    // 4. Multi-access key offline via Home quick-start card.
    console.log('4. Testing Multi-Access key offline...');
    await cdp.eval(`document.querySelector('#view-dichotomous .back-home').click()`);
    await waitFor(() => cdp.eval(`document.querySelectorAll('#home-multi-list .quick-key-card').length > 0`), {
      timeoutMs: 5000,
      label: 'home multi cards'
    });
    await cdp.eval(`document.querySelector('#home-multi-list .quick-key-card').click()`);
    const multiInitial = await waitFor(
      () =>
        cdp.eval(`(() => {
          const chars = document.querySelectorAll('#multi-characters button').length;
          const summary = document.getElementById('multi-summary')?.textContent || '';
          return chars > 0 && summary ? { chars, summary } : null;
        })()`),
      { timeoutMs: 10000, label: 'multi-access key load' }
    );
    await cdp.eval(`document.querySelector('#multi-characters button').click()`);
    await waitFor(() => cdp.eval(`document.querySelectorAll('#multi-states button').length > 0`), {
      timeoutMs: 5000,
      label: 'multi-access states'
    });
    await cdp.eval(`document.querySelector('#multi-states button').click()`);
    const multiAfter = await waitFor(
      () =>
        cdp.eval(`(() => {
          const sel = document.querySelectorAll('#multi-selections li').length;
          const summary = document.getElementById('multi-summary')?.textContent || '';
          return sel > 0 ? { sel, summary } : null;
        })()`),
      { timeoutMs: 5000, label: 'multi-access selection' }
    );
    assert.notEqual(multiAfter.summary, multiInitial.summary);
    await cdp.eval(`document.getElementById('multi-undo').click()`);
    await cdp.eval(`document.getElementById('multi-reset').click()`);
    console.log(`   Multi-access key OK (${multiInitial.chars} characters; filter/undo/reset verified).`);

    // 5. Unified search + species profile + offline photo + drawing + lightbox + glossary popover + bioregion SVG.
    console.log(`5. Opening "${richSpecies.name}" offline via unified search and verifying photo, drawing, glossary & bioregion map...`);
    await cdp.eval(`(() => {
      const input = document.getElementById('unified-search');
      input.focus();
      input.value = ${JSON.stringify(richSpecies.name)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);

    await waitFor(
      () => cdp.eval(`document.querySelectorAll('#unified-search-results a.search-result-item[href^="#/taxon/"]').length > 0`),
      { timeoutMs: 10000, label: 'unified search taxon matches' }
    );
    await cdp.eval(`document.querySelector('#unified-search-results a.search-result-item[href^="#/taxon/"]').click()`);

    const profileCheck = await waitFor(
      () =>
        cdp.eval(`(() => {
          const detail = document.getElementById('species-detail');
          if (!detail || detail.hidden) return null;
          const imgs = Array.from(detail.querySelectorAll('figure.taxon-photo img'));
          if (imgs.length < 2 || imgs.some(img => !img.complete || img.naturalWidth <= 0)) return null;
          const hasSvg = Boolean(detail.querySelector('svg.bioregion-map-svg path'));
          if (!hasSvg) return null;
          const glossTerms = detail.querySelectorAll('.gloss[data-gloss]').length;
          const descLen = (detail.textContent || '').trim().length;
          return {
            srcs: imgs.map(i => i.src),
            sizes: imgs.map(i => i.naturalWidth + 'x' + i.naturalHeight),
            hasSvg,
            glossTerms,
            descLen
          };
        })()`),
      { timeoutMs: 15000, label: 'offline species profile + blob photo & drawing + bioregion SVG render' }
    );
    assert.ok(profileCheck.srcs.every(s => s.startsWith('blob:')), `Expected offline blob: photo srcs, got ${profileCheck.srcs}`);
    assert.ok(profileCheck.hasSvg, 'Expected bioregion SVG map to render offline');
    assert.ok(profileCheck.descLen > 100, 'Expected species description text to render');

    // Test lightbox open & close.
    await cdp.eval(`document.querySelector('#species-detail .taxon-photo-trigger')?.click()`);
    const lightboxImg = await waitFor(
      () =>
        cdp.eval(`(() => {
          const lb = document.getElementById('photo-lightbox');
          const img = lb?.querySelector('.photo-lightbox-img');
          if (!lb || lb.hidden || !img || !img.complete || img.naturalWidth <= 0) return null;
          return { src: img.src, naturalWidth: img.naturalWidth };
        })()`),
      { timeoutMs: 5000, label: 'offline photo lightbox' }
    );
    assert.ok(lightboxImg.src.startsWith('blob:'));
    await cdp.eval(`document.querySelector('.photo-lightbox-close').click()`);

    // Test glossary popover open, switching directly to another definition without closing, and close.
    assert.ok(profileCheck.glossTerms >= 2, `Expected at least 2 glossary terms in profile, got ${profileCheck.glossTerms}`);
    const glossSwitchResult = await cdp.eval(`(() => {
      const terms = Array.from(document.querySelectorAll('#species-detail .gloss[data-gloss]'));
      const first = terms[0];
      const second = terms.find(el => el.dataset.gloss.toLowerCase() !== first.dataset.gloss.toLowerCase());
      if (!first || !second) return null;

      first.click();
      const popover = document.getElementById('gloss-popover');
      const firstTitle = popover && !popover.hidden ? popover.querySelector('h3')?.textContent?.trim() : null;
      const firstActive = first.classList.contains('is-active');
      const firstInteractive = first.getAttribute('role') === 'button' && first.tabIndex === 0;

      // Click a different glossary term while the popover is still open (without closing first).
      second.click();
      const secondTitle = popover && !popover.hidden ? popover.querySelector('h3')?.textContent?.trim() : null;
      const firstStillActive = first.classList.contains('is-active');
      const secondActive = second.classList.contains('is-active');

      // Close via close button and confirm state clears.
      popover.querySelector('.gloss-close')?.click();
      const closedHidden = popover.hidden;
      const secondAfterClose = second.classList.contains('is-active');

      return {
        firstTitle,
        secondTitle,
        firstActive,
        firstInteractive,
        firstStillActive,
        secondActive,
        closedHidden,
        secondAfterClose
      };
    })()`);
    assert.ok(glossSwitchResult, 'Expected two distinct glossary terms in profile description');
    assert.ok(glossSwitchResult.firstTitle && glossSwitchResult.secondTitle, 'Expected both glossary titles to render');
    assert.notEqual(
      glossSwitchResult.firstTitle,
      glossSwitchResult.secondTitle,
      'Clicking a second glossary term while popover is open must switch definitions immediately'
    );
    assert.equal(glossSwitchResult.firstInteractive, true);
    assert.equal(glossSwitchResult.firstActive, true);
    assert.equal(glossSwitchResult.firstStillActive, false);
    assert.equal(glossSwitchResult.secondActive, true);
    assert.equal(glossSwitchResult.closedHidden, true);
    assert.equal(glossSwitchResult.secondAfterClose, false);

    // Verify classification section renders under notes on the taxon view page.
    const classificationCheck = await cdp.eval(`(() => {
      const desc = document.querySelector('#species-detail .taxon-description');
      if (!desc) return null;
      const children = Array.from(desc.children).map(el => el.className);
      const clsEl = desc.querySelector('.classification');
      if (!clsEl) return { children, rows: [] };
      const dts = Array.from(clsEl.querySelectorAll('dt'));
      const dds = Array.from(clsEl.querySelectorAll('dd'));
      const rows = dts.map((dt, i) => ({
        label: dt.textContent.trim(),
        value: dds[i]?.textContent?.trim() || '',
        href: dds[i]?.querySelector('a')?.getAttribute('href') || null
      }));
      const notesIdx = children.findIndex(c => c.split(/\\s+/).includes('notes'));
      const clsIdx = children.findIndex(c => c.split(/\\s+/).includes('classification'));
      return { children, notesIdx, clsIdx, rows };
    })()`);
    assert.ok(classificationCheck, 'Expected taxon description container');
    assert.ok(
      classificationCheck.clsIdx > classificationCheck.notesIdx,
      `Expected classification after notes, got order ${JSON.stringify(classificationCheck.children)}`
    );
    assert.deepEqual(
      classificationCheck.rows.map(r => [r.label, r.value]),
      [
        ['Kingdom', 'Plantae'],
        ['Phylum', 'Tracheophyta'],
        ['Class', 'Magnoliopsida'],
        ['Order', 'Asterales'],
        ['Family', 'Asteraceae']
      ]
    );
    assert.match(
      classificationCheck.rows.find(r => r.label === 'Family')?.href || '',
      /^#\/taxon\/[0-9a-f-]{36}$/,
      'Expected Family classification row to link to its offline taxon page'
    );
    const taxonSubtitleDisplay = await cdp.eval(`getComputedStyle(document.querySelector('.header-subtitle')).display`);
    assert.equal(taxonSubtitleDisplay, 'none', 'Expected header subtitle to be hidden on taxon view page');

    // Verify geolocation was NEVER auto-prompted when rendering the species bioregion map.
    const geoCallsBeforeOptIn = await cdp.eval(`window.__geoCallCount || 0`);
    assert.equal(geoCallsBeforeOptIn, 0, `Expected 0 automatic geolocation calls, got ${geoCallsBeforeOptIn}`);

    // 5b. Test Set my location offline: pick bioregion without GPS, verify persistence across reload, taxon dot, and clean clear.
    console.log('5b. Testing Set my location flow offline (manual selection, persistence, taxon dot, clear)...');
    await cdp.eval(`document.getElementById('location-link').click()`);
    await waitFor(
      () =>
        cdp.eval(`(() => {
          const view = document.getElementById('view-location');
          const paths = document.querySelectorAll('#location-map-host svg.location-picker-svg path.location-picker-region').length;
          const select = document.getElementById('location-region-select');
          return view?.classList.contains('visible') && paths === 28 && select && !select.disabled ? true : null;
        })()`),
      { timeoutMs: 10000, label: 'offline #/location map and region selector' }
    );

    // Initially no bioregion is highlighted on the picker map.
    const initialHighlighted = await cdp.eval(
      `document.querySelectorAll('#location-map-host path.location-picker-region.is-selected').length`
    );
    assert.equal(initialHighlighted, 0, 'Expected no bioregion highlighted before selection');

    // Click directly on the offline SVG map (inside Wimmera) to verify map-tap coordinate picking & bioregion highlight.
    await cdp.eval(`(() => {
      const svg = document.querySelector('#location-map-host svg.location-picker-svg');
      const path = svg.querySelector('path[data-code="Wim"]');
      const bbox = path.getBBox();
      const ctm = svg.getScreenCTM();
      const pt = new DOMPoint(bbox.x + bbox.width / 2, bbox.y + bbox.height / 2).matrixTransform(ctm);
      svg.dispatchEvent(new MouseEvent('click', { clientX: pt.x, clientY: pt.y, bubbles: true }));
    })()`);

    const locAfterMapTap = await waitFor(
      () =>
        cdp.eval(`(() => {
          const label = document.getElementById('location-link-label')?.textContent?.trim() || '';
          const dotHidden = document.querySelector('#location-map-host .bioregion-user-layer')?.hasAttribute('hidden');
          const stored = localStorage.getItem('vicflora-user-location');
          const selected = Array.from(document.querySelectorAll('#location-map-host path.location-picker-region.is-selected'));
          const layer = document.querySelector('#location-map-host .location-picker-layer');
          const unselected = document.querySelector('#location-map-host path.location-picker-region:not(.is-selected)');
          if (label !== 'Wimmera' || dotHidden || !stored || selected.length !== 1) return null;
          return {
            label,
            stored: JSON.parse(stored),
            selectedCodes: selected.map(el => el.dataset.code),
            selectedAttr: selected[0].getAttribute('data-selected'),
            isTopInLayer: layer?.lastElementChild === selected[0],
            selectedFill: getComputedStyle(selected[0]).fill,
            unselectedFill: unselected ? getComputedStyle(unselected).fill : null
          };
        })()`),
      { timeoutMs: 5000, label: 'manual map click saved and highlighted Wimmera' }
    );
    assert.equal(locAfterMapTap.stored.source, 'manual');
    assert.equal(locAfterMapTap.stored.bioregionCode, 'Wim');
    assert.deepEqual(locAfterMapTap.selectedCodes, ['Wim']);
    assert.equal(locAfterMapTap.selectedAttr, 'true');
    assert.equal(locAfterMapTap.isTopInLayer, true);
    assert.notEqual(locAfterMapTap.selectedFill, locAfterMapTap.unselectedFill);

    // Expand radius via slider -> draws radius circle, highlights multiple intersecting bioregions, and does not shift the map.
    const mapTopBeforeRadius = await cdp.eval(
      `document.querySelector('#location-map-host .location-picker-card').getBoundingClientRect().top`
    );
    await cdp.eval(`(() => {
      const slider = document.getElementById('location-radius-slider');
      slider.value = '100';
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    const areaAfterRadius = await waitFor(
      () =>
        cdp.eval(`(() => {
          const selected = Array.from(document.querySelectorAll('#location-map-host path.location-picker-region.is-selected'));
          const circle = document.querySelector('#location-map-host .bioregion-radius-circle');
          const summary = document.getElementById('location-current-summary')?.textContent?.trim() || '';
          const covered = document.getElementById('location-covered-regions');
          const mapTop = document.querySelector('#location-map-host .location-picker-card')?.getBoundingClientRect().top;
          const label = document.getElementById('location-link-label')?.textContent?.trim() || '';
          const stored = localStorage.getItem('vicflora-user-location');
          if (!stored || selected.length < 2 || !circle || circle.hasAttribute('hidden')) return null;
          return {
            selectedCodes: selected.map(el => el.dataset.code),
            circleR: Number(circle.getAttribute('r')),
            summary,
            coveredVisible: covered ? !covered.hidden : false,
            mapTop,
            label,
            stored: JSON.parse(stored)
          };
        })()`),
      { timeoutMs: 5000, label: '100 km radius highlighted multiple bioregions and rendered circle' }
    );
    assert.equal(areaAfterRadius.stored.radiusKm, 100);
    assert.ok(areaAfterRadius.selectedCodes.length >= 2);
    assert.ok(areaAfterRadius.circleR > 50);
    assert.match(areaAfterRadius.summary, /^Location set to Wimmera \(\+\d+ bioregions?\)$/);
    assert.equal(areaAfterRadius.coveredVisible, true);
    assert.equal(areaAfterRadius.mapTop, mapTopBeforeRadius, 'Changing radius must not reflow or shift the map');
    assert.match(areaAfterRadius.label, /^Wimmera \+\d+$/);

    // Select a different bioregion via the dropdown (resets radius to 0 and validates interior-point dot plotting & highlight update).
    await cdp.eval(`(() => {
      const sel = document.getElementById('location-region-select');
      sel.value = 'GipP';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);

    const locAfterSelect = await waitFor(
      () =>
        cdp.eval(`(() => {
          const label = document.getElementById('location-link-label')?.textContent?.trim() || '';
          const summary = document.getElementById('location-current-summary')?.textContent?.trim() || '';
          const dotHidden = document.querySelector('#location-map-host .bioregion-user-layer')?.hasAttribute('hidden');
          const stored = localStorage.getItem('vicflora-user-location');
          const selected = Array.from(document.querySelectorAll('#location-map-host path.location-picker-region.is-selected'));
          const wimSelected = document.querySelector('#location-map-host path[data-code="Wim"]')?.classList.contains('is-selected');
          if (label !== 'Gippsland Plain' || dotHidden || !stored || selected.length !== 1) return null;
          return {
            label,
            summary,
            stored: JSON.parse(stored),
            selectedCodes: selected.map(el => el.dataset.code),
            wimSelected
          };
        })()`),
      { timeoutMs: 5000, label: 'manual location applied, stored, and highlighted GipP' }
    );
    assert.equal(locAfterSelect.stored.source, 'manual');
    assert.equal(locAfterSelect.stored.bioregionCode, 'GipP');
    assert.match(locAfterSelect.summary, /^Location set to Gippsland Plain/);
    assert.deepEqual(locAfterSelect.selectedCodes, ['GipP']);
    assert.equal(locAfterSelect.wimSelected, false);

    // Navigate back to the species profile and verify the blue user dot is shown.
    await cdp.eval(`window.location.hash = ${JSON.stringify(`#/taxon/${richSpecies.taxonId}`)}`);
    const taxonDotVisible = await waitFor(
      () =>
        cdp.eval(`(() => {
          const layer = document.querySelector('#species-detail .bioregion-user-layer');
          return layer && !layer.hasAttribute('hidden') ? true : null;
        })()`),
      { timeoutMs: 5000, label: 'user location dot on taxon map' }
    );
    assert.equal(taxonDotVisible, true);

    // Reload while still offline and verify saved location persists automatically.
    await cdp.send('Page.reload', { ignoreCache: false });
    const persistedAfterReload = await waitFor(
      () =>
        cdp.eval(`(() => {
          const label = document.getElementById('location-link-label')?.textContent?.trim() || '';
          const layer = document.querySelector('#species-detail .bioregion-user-layer');
          return label === 'Gippsland Plain' && layer && !layer.hasAttribute('hidden') ? { label } : null;
        })()`),
      { timeoutMs: 15000, label: 'persisted manual location after offline reload' }
    );
    assert.equal(persistedAfterReload.label, 'Gippsland Plain');

    // Verify unified search filters taxa by the saved bioregion and provides a one-tap "Show all Victoria" toggle.
    await cdp.eval(`document.getElementById('location-link').click()`);
    await waitFor(
      () =>
        cdp.eval(`(() => {
          const s = document.getElementById('location-region-select');
          const selected = document.querySelectorAll('#location-map-host path.location-picker-region.is-selected');
          return s && !s.disabled && selected.length === 1 && selected[0].dataset.code === 'GipP' ? true : null;
        })()`),
      { timeoutMs: 5000, label: 'location select ready and persisted GipP highlighted after reload' }
    );
    await cdp.eval(`(() => {
      const sel = document.getElementById('location-region-select');
      sel.value = 'MuM';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitFor(
      () =>
        cdp.eval(`(() => {
          const label = document.getElementById('location-link-label')?.textContent?.trim();
          const selected = document.querySelectorAll('#location-map-host path.location-picker-region.is-selected');
          return label === 'Murray Mallee' && selected.length === 1 && selected[0].dataset.code === 'MuM' ? true : null;
        })()`),
      { timeoutMs: 5000, label: 'location changed to Murray Mallee and MuM highlighted' }
    );

    // Search "Cyathea" (tree ferns absent from Murray Mallee) -> 0 keys & 0 taxa in Murray Mallee, with Show all Victoria button.
    await cdp.eval(`(() => {
      const input = document.getElementById('unified-search');
      input.focus();
      input.value = 'Cyathea';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    const filteredEmpty = await waitFor(
      () =>
        cdp.eval(`(() => {
          const box = document.getElementById('unified-search-results');
          if (!box || box.hidden) return null;
          const taxaLinks = box.querySelectorAll('a.search-result-item[href^="#/taxon/"]').length;
          const dichLinks = box.querySelectorAll('a.search-result-item[href^="#/key/"]').length;
          const toggle = box.querySelector('[data-search-location-toggle="all"]');
          const text = box.textContent || '';
          return toggle && /No (?:keys or )?taxa in Murray Mallee/i.test(text) ? { taxaLinks, dichLinks, text } : null;
        })()`),
      { timeoutMs: 5000, label: 'Murray Mallee filtered-empty state for Cyathea' }
    );
    assert.equal(filteredEmpty.taxaLinks, 0);
    assert.equal(filteredEmpty.dichLinks, 0);

    // Click "Show all Victoria" -> Cyathea key & taxa appear and toggle flips to "Filter to Murray Mallee".
    await cdp.eval(`document.querySelector('#unified-search-results [data-search-location-toggle="all"]').click()`);
    const unfilteredShown = await waitFor(
      () =>
        cdp.eval(`(() => {
          const box = document.getElementById('unified-search-results');
          const taxaLinks = box?.querySelectorAll('a.search-result-item[href^="#/taxon/"]').length || 0;
          const dichLinks = box?.querySelectorAll('a.search-result-item[href^="#/key/"]').length || 0;
          const dichBadge = box?.querySelector('a.search-result-item[href="#/key/4330"] .result-badge--dich')?.textContent?.trim() || '';
          const refilterBtn = box?.querySelector('[data-search-location-toggle="region"]');
          return taxaLinks > 0 && dichLinks > 0 && refilterBtn ? { taxaLinks, dichLinks, dichBadge } : null;
        })()`),
      { timeoutMs: 5000, label: 'Show all Victoria toggle restores Cyathea key and taxa' }
    );
    assert.ok(unfilteredShown.taxaLinks > 0);
    assert.ok(unfilteredShown.dichLinks > 0);
    assert.equal(unfilteredShown.dichBadge, '5 taxa');
    await cdp.eval(`document.getElementById('unified-search-clear').click()`);

    // Search "Hibbertia" in Murray Mallee -> dichotomous key pill shows regional count ("6 taxa", not "Key 2245"),
    // and switches to statewide ("39 taxa") when "Show all Victoria" is clicked.
    await cdp.eval(`(() => {
      const input = document.getElementById('unified-search');
      input.focus();
      input.value = 'Hibbertia';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    const hibbertiaDichMuM = await waitFor(
      () =>
        cdp.eval(`(() => {
          const badge = document.querySelector('#unified-search-results a.search-result-item[href="#/key/2245"] .result-badge--dich')?.textContent?.trim() || '';
          return badge || null;
        })()`),
      { timeoutMs: 5000, label: 'Hibbertia dichotomous key regional taxon pill in search' }
    );
    assert.equal(hibbertiaDichMuM, '6 taxa');
    await cdp.eval(`document.querySelector('#unified-search-results [data-search-location-toggle="all"]').click()`);
    const hibbertiaDichAll = await waitFor(
      () =>
        cdp.eval(`(() => {
          const badge = document.querySelector('#unified-search-results a.search-result-item[href="#/key/2245"] .result-badge--dich')?.textContent?.trim() || '';
          return badge === '39 taxa' ? badge : null;
        })()`),
      { timeoutMs: 5000, label: 'Hibbertia dichotomous key statewide taxon pill in search' }
    );
    assert.equal(hibbertiaDichAll, '39 taxa');
    await cdp.eval(`document.getElementById('unified-search-clear').click()`);

    // 5c. Test Multi-Access key filtering in Murray Mallee (Acacia of Victoria: 146 -> 51, Bipinnate -> 0 + Clear location -> 17).
    console.log('5c. Testing Multi-Access & Dichotomous key filtering by saved location offline...');
    await cdp.eval(`window.location.hash = '#/multi/80a71d25-f9c5-4ff7-b64e-5888353f317c'`);
    const acaciaFiltered = await waitFor(
      () =>
        cdp.eval(`(() => {
          const summary = document.getElementById('multi-summary')?.textContent || '';
          return /51 taxa in Murray Mallee/i.test(summary) && /Remaining: 51/i.test(summary) ? summary : null;
        })()`),
      { timeoutMs: 5000, label: 'Acacia multi-access key filtered to 51 taxa in Murray Mallee' }
    );
    assert.match(acaciaFiltered, /51 taxa in Murray Mallee/i);

    await cdp.eval(`Array.from(document.querySelectorAll('#multi-characters button')).find(b => b.textContent.trim() === 'Foliage type').click()`);
    await waitFor(
      () => cdp.eval(`Boolean(Array.from(document.querySelectorAll('#multi-states button')).find(b => b.textContent.trim() === 'Bipinnate'))`),
      { timeoutMs: 5000, label: 'Foliage type Bipinnate state button' }
    );
    await cdp.eval(`Array.from(document.querySelectorAll('#multi-states button')).find(b => b.textContent.trim() === 'Bipinnate').click()`);

    const multiZeroNotice = await waitFor(
      () =>
        cdp.eval(`(() => {
          const rem = document.getElementById('multi-remaining');
          const clearBtn = rem?.querySelector('[data-clear-location]');
          const text = rem?.textContent || '';
          return clearBtn && /0 taxa remaining in Murray Mallee/i.test(text) && /17 elsewhere in Victoria/i.test(text) ? text : null;
        })()`),
      { timeoutMs: 5000, label: 'Acacia 0 taxa in Murray Mallee + Clear location button' }
    );
    assert.match(multiZeroNotice, /17 elsewhere in Victoria/i);

    // Click Clear location inside multi-access -> preserves Foliage type: Bipinnate and recovers 17 taxa.
    await cdp.eval(`document.querySelector('#multi-remaining [data-clear-location]').click()`);
    const multiRecovered = await waitFor(
      () =>
        cdp.eval(`(() => {
          const summary = document.getElementById('multi-summary')?.textContent || '';
          const sels = document.getElementById('multi-selections')?.textContent || '';
          const locLabel = document.getElementById('location-link-label')?.textContent?.trim() || '';
          return locLabel === 'Set location' && /Remaining: 17/i.test(summary) && /Bipinnate/i.test(sels)
            ? { summary, sels }
            : null;
        })()`),
      { timeoutMs: 5000, label: 'Clear location recovers 17 bipinnate wattles preserving selection' }
    );
    assert.match(multiRecovered.summary, /Remaining: 17/i);
    await cdp.eval(`document.getElementById('multi-reset').click()`);

    // 5d. Re-set Murray Mallee and test Dichotomous key filtering (Key 2088 Pontederiaceae & Key 1924 Adiantum).
    await cdp.eval(`document.getElementById('location-link').click()`);
    await waitFor(
      () => cdp.eval(`(() => { const s = document.getElementById('location-region-select'); return s && !s.disabled; })()`),
      { timeoutMs: 5000, label: 'location select ready for dichotomous check' }
    );
    await cdp.eval(`(() => {
      const sel = document.getElementById('location-region-select');
      sel.value = 'MuM';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitFor(
      () => cdp.eval(`document.getElementById('location-link-label')?.textContent?.trim() === 'Murray Mallee'`),
      { timeoutMs: 5000, label: 'Murray Mallee re-set' }
    );

    // Key 2088 (Pontederiaceae): hides Pontederia cordata, shows only Eichhornia crassipes (with "1 taxon" corner count).
    await cdp.eval(`window.location.hash = '#/key/2088'`);
    const key2088Opts = await waitFor(
      () =>
        cdp.eval(`(() => {
          const btns = Array.from(document.querySelectorAll('#dichotomous-options > button[data-index]'));
          const title = document.querySelector('#dichotomous-header strong')?.textContent?.trim() || '';
          return title === 'Pontederiaceae' && btns.length === 1
            ? btns.map(b => ({ text: b.textContent.trim(), count: b.querySelector('.dich-option-count')?.textContent?.trim() || '' }))
            : null;
        })()`),
      { timeoutMs: 5000, label: 'Key 2088 filtered to Eichhornia crassipes in Murray Mallee' }
    );
    assert.equal(key2088Opts.length, 1);
    assert.match(key2088Opts[0].text, /Eichhornia crassipes/i);
    assert.doesNotMatch(key2088Opts[0].text, /Pontederia/i);
    assert.equal(key2088Opts[0].count, '1 taxon');

    // Verify Home key pill counts also reflect Murray Mallee (Acacia 146 -> 51 taxa, root dich shrinks).
    const homeCountsMuM = await cdp.eval(`(() => {
      const dichCount = document.getElementById('home-dich-count')?.textContent?.trim() || '';
      const acaciaCard = Array.from(document.querySelectorAll('#home-multi-list .quick-key-card')).find(c => /acacia/i.test(c.textContent));
      return { dichCount, acaciaCount: acaciaCard?.querySelector('.quick-key-count')?.textContent?.trim() || '' };
    })()`);
    assert.equal(homeCountsMuM.acaciaCount, '51 taxa');
    assert.notEqual(homeCountsMuM.dichCount, homeCountsStatewide.dichCount);

    // Key 1924 (Adiantum): 0 taxa in Murray Mallee -> Clear location button recovers Adiantum leads.
    await cdp.eval(`window.location.hash = '#/key/1924'`);
    const adiantumEmpty = await waitFor(
      () =>
        cdp.eval(`(() => {
          const opts = document.getElementById('dichotomous-options');
          const clearBtn = opts?.querySelector('[data-clear-location]');
          const banner = document.getElementById('location-banner');
          const bannerName = document.getElementById('location-banner-name')?.textContent?.trim() || '';
          const text = opts?.textContent || '';
          return clearBtn && banner && !banner.hidden && bannerName === 'Murray Mallee' && /0 taxa remaining in Murray Mallee/i.test(text)
            ? { text, bannerName }
            : null;
        })()`),
      { timeoutMs: 5000, label: 'Key 1924 Adiantum 0 taxa in Murray Mallee + active location banner' }
    );
    assert.match(adiantumEmpty.text, /0 taxa remaining in Murray Mallee/i);

    // 5e. Test genus page species list (Hibbertia) filtered to Murray Mallee + Clear button on active-location banner.
    console.log('5e. Testing genus species list (Hibbertia) & active-location banner Clear button...');
    await cdp.eval(`window.location.hash = '#/taxon/73ff9ddb-8eea-4734-86a6-b32984e34356'`);
    const hibbertiaFiltered = await waitFor(
      () =>
        cdp.eval(`(() => {
          const heading = document.querySelector('#species-detail .genus-species-section h4')?.textContent?.trim() || '';
          const links = Array.from(document.querySelectorAll('#species-detail .genus-species-list a[href^="#/taxon/"]'));
          const banner = document.getElementById('location-banner');
          return heading === 'Species in Murray Mallee (6)' && links.length === 6 && banner && !banner.hidden
            ? { heading, count: links.length, firstHref: links[0].getAttribute('href'), firstName: links[0].textContent.trim() }
            : null;
        })()`),
      { timeoutMs: 5000, label: 'Hibbertia genus page filtered to 6 species in Murray Mallee' }
    );
    assert.equal(hibbertiaFiltered.count, 6);

    // Click Clear on the active-location banner -> banner hides and Hibbertia expands to all 38 Victorian species.
    await cdp.eval(`document.getElementById('location-banner-clear').click()`);
    const hibbertiaCleared = await waitFor(
      () =>
        cdp.eval(`(() => {
          const label = document.getElementById('location-link-label')?.textContent?.trim() || '';
          const banner = document.getElementById('location-banner');
          const heading = document.querySelector('#species-detail .genus-species-section h4')?.textContent?.trim() || '';
          const count = document.querySelectorAll('#species-detail .genus-species-list a[href^="#/taxon/"]').length;
          const stored = localStorage.getItem('vicflora-user-location');
          const geoCalls = window.__geoCallCount || 0;
          const highlighted = document.querySelectorAll('#location-map-host path.location-picker-region.is-selected').length;
          return label === 'Set location' && banner?.hidden && stored === null && heading === 'Species (38)' && count === 38 && highlighted === 0
            ? { heading, count, geoCalls, highlighted }
            : null;
        })()`),
      { timeoutMs: 5000, label: 'Banner Clear resets location and expands Hibbertia to 38 species' }
    );
    assert.equal(hibbertiaCleared.geoCalls, 0, 'Manual location flow must never call geolocation');

    // Clicking a species link on the genus page navigates to that species profile.
    await cdp.eval(`document.querySelector('#species-detail .genus-species-list a[href^="#/taxon/"]').click()`);
    const speciesFromGenus = await waitFor(
      () =>
        cdp.eval(`(() => {
          const badge = document.getElementById('species-rank-badge')?.textContent?.trim() || '';
          const title = document.querySelector('#species-detail h3')?.textContent?.trim() || '';
          return badge === 'Species' && /^Hibbertia\\s/.test(title) ? title : null;
        })()`),
      { timeoutMs: 5000, label: 'navigate from genus species list to species profile' }
    );
    assert.match(speciesFromGenus, /^Hibbertia\s/);

    // 5f. Test in-app Back/Forward buttons and committed search history (no per-keystroke clutter, Back returns to final search list).
    console.log('5f. Testing in-app Back/Forward history buttons and committed search results history...');
    const taxonHashBeforeSearch = await cdp.eval(`window.location.hash`);
    const historyLenBeforeSearch = await cdp.eval(`window.history.length`);
    await cdp.eval(`(() => {
      const input = document.getElementById('unified-search');
      input.focus();
      for (const q of ['Ac', 'Aca', 'Acac', 'Acacia']) {
        input.value = q;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    })()`);
    await waitFor(
      () =>
        cdp.eval(`document.body.classList.contains('is-searching') && document.querySelectorAll('#unified-search-results a.search-result-item[href^="#/taxon/"]').length > 0`),
      { timeoutMs: 5000, label: 'Acacia search takeover opened' }
    );
    // Typing multiple keystrokes must NOT push any history entries.
    const historyLenWhileTyping = await cdp.eval(`window.history.length`);
    assert.equal(historyLenWhileTyping, historyLenBeforeSearch, 'Typing search keystrokes must not push history entries');

    await cdp.eval(`document.querySelector('#unified-search-results a.search-result-item[href^="#/taxon/"]').click()`);
    const acaciaFromSearch = await waitFor(
      () =>
        cdp.eval(`(() => {
          const hash = window.location.hash;
          const searching = document.body.classList.contains('is-searching');
          const inputVal = document.getElementById('unified-search')?.value || '';
          const backDisabled = document.getElementById('history-back-btn')?.disabled;
          const fwdDisabled = document.getElementById('history-forward-btn')?.disabled;
          return hash !== ${JSON.stringify(taxonHashBeforeSearch)} && !hash.startsWith('#/search/') && !searching && inputVal === '' && backDisabled === false && fwdDisabled === true
            ? { hash, searching, inputVal, backDisabled, fwdDisabled }
            : null;
        })()`),
      { timeoutMs: 5000, label: 'navigated from search to Acacia taxon with cleared search and Back enabled' }
    );

    // Click in-app Back -> returns to the committed final search results list (#/search/Acacia) without focusing input.
    await cdp.eval(`document.getElementById('history-back-btn').click()`);
    const backToSearchResults = await waitFor(
      () =>
        cdp.eval(`(() => {
          const hash = window.location.hash;
          const searching = document.body.classList.contains('is-searching');
          const input = document.getElementById('unified-search');
          const resultsCount = document.querySelectorAll('#unified-search-results a.search-result-item').length;
          const backDisabled = document.getElementById('history-back-btn')?.disabled;
          const fwdDisabled = document.getElementById('history-forward-btn')?.disabled;
          return hash === '#/search/Acacia' && searching && input?.value === 'Acacia' && resultsCount > 0 && backDisabled === false && fwdDisabled === false
            ? { hash, searching, inputVal: input.value, inputFocused: document.activeElement === input, resultsCount }
            : null;
        })()`),
      { timeoutMs: 5000, label: 'in-app Back returned to committed #/search/Acacia results list' }
    );
    assert.equal(backToSearchResults.inputFocused, false, 'Returning to search results should not pop up keyboard');

    // Click in-app Back a second time -> returns straight to the Hibbertia species page (proving only 1 search entry was pushed).
    await cdp.eval(`document.getElementById('history-back-btn').click()`);
    const afterSecondBack = await waitFor(
      () =>
        cdp.eval(`(() => {
          const hash = window.location.hash;
          const searching = document.body.classList.contains('is-searching');
          const inputVal = document.getElementById('unified-search')?.value || '';
          const fwdDisabled = document.getElementById('history-forward-btn')?.disabled;
          return hash === ${JSON.stringify(taxonHashBeforeSearch)} && !searching && inputVal === '' && fwdDisabled === false
            ? { hash, searching, inputVal, fwdDisabled }
            : null;
        })()`),
      { timeoutMs: 5000, label: 'second in-app Back returned to Hibbertia species with search cleared' }
    );
    assert.equal(afterSecondBack.searching, false);
    assert.equal(afterSecondBack.inputVal, '');

    // Forward once -> back to #/search/Acacia; Forward again -> back to the Acacia taxon.
    await cdp.eval(`document.getElementById('history-forward-btn').click()`);
    await waitFor(
      () =>
        cdp.eval(`window.location.hash === '#/search/Acacia' && document.body.classList.contains('is-searching')`),
      { timeoutMs: 5000, label: 'first in-app Forward returned to #/search/Acacia' }
    );
    await cdp.eval(`document.getElementById('history-forward-btn').click()`);
    const afterInAppForward = await waitFor(
      () =>
        cdp.eval(`(() => {
          const hash = window.location.hash;
          const searching = document.body.classList.contains('is-searching');
          const fwdDisabled = document.getElementById('history-forward-btn')?.disabled;
          const backDisabled = document.getElementById('history-back-btn')?.disabled;
          return hash === ${JSON.stringify(acaciaFromSearch.hash)} && !searching && fwdDisabled === true && backDisabled === false
            ? { hash, searching, fwdDisabled, backDisabled }
            : null;
        })()`),
      { timeoutMs: 5000, label: 'second in-app Forward returned to Acacia taxon' }
    );
    assert.equal(afterInAppForward.searching, false);

    // Confirm ZERO HTTP requests hit our server during the entire offline phase!
    const offlineServerHits = server.requests.slice(requestsBeforeOffline);
    assert.equal(offlineServerHits.length, 0, `Expected 0 server hits while offline, got: ${JSON.stringify(offlineServerHits)}`);
    console.log(
      `   Offline profile & location OK: blob images [${profileCheck.sizes.join(', ')}], lightbox OK, bioregion SVG OK, manual location + persistence + clear OK (0 GPS prompts), 0 server hits.`
    );

    // 6. About controls: verify status, drop offline images, go back online, re-download.
    console.log('6. Testing About offline photo controls (drop + re-download)...');
    await cdp.eval(`document.getElementById('about-link').click()`);
    const aboutText = await waitFor(
      () =>
        cdp.eval(`(() => {
          const core = document.getElementById('offline-core-status')?.textContent || '';
          const photos = document.getElementById('photos-status')?.textContent || '';
          return core && photos ? { core, photos } : null;
        })()`),
      { timeoutMs: 5000, label: 'About offline status' }
    );
    assert.match(aboutText.core, /ready|offline/i);
    assert.match(aboutText.photos, /offline/i);

    // Click Drop offline images button.
    await cdp.eval(`Array.from(document.querySelectorAll('#offline-controls button')).find(b => /drop/i.test(b.textContent)).click()`);
    await waitFor(
      () => cdp.eval(`(async () => !(await caches.keys()).includes('vicflora-photos'))()`),
      { timeoutMs: 5000, label: 'vicflora-photos cache deleted' }
    );

    // Re-enable network and click Download offline images.
    offlinePhase = false;
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1
    });
    await waitFor(
      () => cdp.eval(`Boolean(Array.from(document.querySelectorAll('#offline-controls button')).find(b => /download/i.test(b.textContent)))`),
      { timeoutMs: 5000, label: 'Download offline images button' }
    );
    await cdp.eval(`Array.from(document.querySelectorAll('#offline-controls button')).find(b => /download/i.test(b.textContent)).click()`);
    await waitFor(
      () =>
        cdp.eval(`(async () => {
          if (!(await caches.keys()).includes('vicflora-photos')) return false;
          return (await (await caches.open('vicflora-photos')).keys()).length === ${richSpecies.expectedShards + 1};
        })()`),
      { timeoutMs: 90000, label: 'vicflora-photos re-synced' }
    );

    // Verify manual "Check for updates" button reports up-to-date when nothing changed.
    await waitFor(
      () => cdp.eval(`Boolean(document.querySelector('[data-check-updates]'))`),
      { timeoutMs: 5000, label: 'Check for updates button' }
    );
    await cdp.eval(`document.querySelector('[data-check-updates]').click()`);
    const upToDateMsg = await waitFor(
      () =>
        cdp.eval(`(() => {
          const text = document.getElementById('offline-core-status')?.textContent || '';
          const btn = document.querySelector('[data-check-updates]');
          return /everything is up to date/i.test(text) && btn ? text : null;
        })()`),
      { timeoutMs: 15000, label: 'Check for updates up-to-date message' }
    );
    assert.match(upToDateMsg, /everything is up to date/i);
    console.log('   Drop + re-download + Check for updates (up-to-date) verified cleanly.');

    // 7. Simulate a CSS-only app-shell deploy: click Check for updates and verify new SW activates, version rotates, and 0 data/photo files re-download!
    console.log('7. Simulating a CSS-only deploy and verifying Check for updates + 0 data/photo re-downloads...');
    const newShellHash = 'eeeeeeeeeeee';
    const nextManifest = { ...manifest, shellHash: newShellHash };
    const cssBody = fs.readFileSync(path.join(PUBLIC_DIR, 'styles.css'), 'utf8') + '\n/* css-only deploy test */\n';
    server.overrides.set('/styles.css', { body: cssBody, contentType: 'text/css; charset=utf-8' });
    server.overrides.set('/data/manifest.json', {
      body: JSON.stringify(nextManifest, null, 2),
      contentType: 'application/json; charset=utf-8'
    });
    server.overrides.set('/data/sw-manifest.js', {
      body: `self.__VICFLORA_MANIFEST__ = ${JSON.stringify(nextManifest, null, 2)};\n`,
      contentType: 'application/javascript; charset=utf-8'
    });

    const requestsBeforeUpdate = server.requests.length;
    await cdp.eval(`document.querySelector('[data-check-updates]').click()`);

    const updated = await waitFor(
      () =>
        cdp.eval(`(async () => {
          const ver = document.getElementById('app-version')?.textContent?.trim() || '';
          const names = await caches.keys();
          if (ver !== 'v${newShellHash.slice(0, 7)}') return null;
          return { ver, names: names.sort() };
        })()`),
      { timeoutMs: 20000, label: 'CSS-only SW update + reload' }
    );

    assert.deepEqual(updated.names, ['vicflora-data', 'vicflora-photos', `vicflora-shell-${newShellHash}`]);
    const updateRequests = server.requests.slice(requestsBeforeUpdate).map(r => r.path);
    const redownloadedData = updateRequests.filter(p => p.startsWith('/data/') && !p.endsWith('sw-manifest.js') && !p.endsWith('index.json'));
    const redownloadedShards = updateRequests.filter(p => p.endsWith('.bin'));
    assert.deepEqual(redownloadedData, [], `CSS-only deploy should NOT re-download JSON bundles: ${redownloadedData}`);
    assert.deepEqual(redownloadedShards, [], `CSS-only deploy should NOT re-download photo shards: ${redownloadedShards}`);
    console.log(
      `   Shell updated to ${updated.ver}; caches=${JSON.stringify(updated.names)}; 0 data bundles and 0 photo shards re-downloaded!`
    );

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
    console.log('\n✅ Real-browser offline E2E acceptance test PASSED!');
  } finally {
    cdp.close();
    await chrome.close();
    await server.close();
  }
}

run().catch(error => {
  console.error('\n❌ Real-browser offline E2E test FAILED:\n', error);
  process.exit(1);
});
