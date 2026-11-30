# VicFlora Offline Keys

https://vicfloraoffline.netlify.app/

VicFlora offers multiple keys to let you identify plants. But the website is pretty slow, and sometimes you're looking at plants where you don't have reception. What if there was a way to use the VicFlora keys without any internet at all?

This project imports the VicFlora keys (both dichotomous and multi-access) and hosts them in a self-contained SPA website that can be saved to your mobile home screen for offline use.

## Prerequisites

Node.js 18 or newer (zero npm dependencies). ImageMagick (`magick`) is only
required if you re-run `npm run fetch:photos`.

## Scraping Workflow

### 1. Multi-access (Lucid) keys

```bash
node main.js multi-access
```

This fetches every available Lucid bundle, decompresses the matrices, and writes
each key to `vicflora-data/key-<id>-complete.json`.

#### Bryophyte keys and other manual additions

Some Lucid keys (notably the bryophyte suite) are not exposed through the
VicFlora GraphQL feed. The scraper merges two data sources:

1. `multiAccessKeys` returned by GraphQL.
2. A local fallback list in `vicflora-data/manual-multi-access-keys.json`.

If a key you need isn’t in the GraphQL list, add an entry to
`manual-multi-access-keys.json` with the Lucid bundle URL, for example:

```json
[
  {
    "id": "hornworts-thallose-liverworts",
    "title": "Multi-access key to the hornworts and thallose liverworts of Victoria",
    "location": "https://vicflora-cdn.rbg.vic.gov.au/lucid-keys/thallose-liverworts-and-hornworts.js"
  }
]
```

You can find the CDN URLs by opening the key on VicFlora and watching the
network pane for `https://vicflora-cdn.rbg.vic.gov.au/lucid-keys/*.js` requests.
The scraper automatically tolerates UTF-16 Lucid bundles, so once the entry is
present the next `node main.js multi-access` run will pull it in.

### 2. Dichotomous (KeyBase) keys

```bash
node main.js identification
```

The downloader:

1. Parses `keybase-list.html`. Keep this file synchronised with the HTML list at
   <https://keybase.rbg.vic.gov.au/projects/show/10> (the Flora of Victoria project).
   Copy the `<div id="list">…</div>` markup from the site and paste it into
   `keybase-list.html` before you run the script.
2. Downloads each `https://keybase.rbg.vic.gov.au/keys/export/<id>?format=json`
   export into `keybase-data/<id>.json` (skipping ones that are already saved).

### 3. Taxon descriptions

```bash
node scripts/fetch-descriptions.js            # every taxon linked from a key
node scripts/fetch-descriptions.js --key 2168 # just the taxa in one key
```

Fetches each taxon's VicFlora profile (description, distribution & habitat,
notes), common names, and higher classification (kingdom through family) via
GraphQL, sanitizes the HTML, and stores it in
`vicflora-data/taxon-descriptions.json`. Already-fetched taxa are skipped. The
web build copies it to `web/public/data/descriptions.json`, which the app loads
on demand for key results and the Species Search tab.

```bash
node scripts/fetch-glossary.js
```

Fetches the VicFlora glossary (~880 terms) into `vicflora-data/glossary.json`.
The app marks botanical terms in key leads and descriptions with a faint dotted
underline; tapping one shows its definition. Units, place names and everyday
words (see `STOP_TERMS` in `web/public/modules/glossary.js`) are left unmarked.

```bash
npm run fetch:photos
```

Fetches each species and infraspecific taxon's VicFlora hero image and any
paired botanical line drawing (Flora of Victoria illustration), downscales them
to 400px WebP (q70, requires ImageMagick `magick`), and packs the images into
80 stable hash-bucketed (~1.2 MB) content-hashed binary shards plus an index in
`vicflora-data/photos/`. The web app waits for the core service worker install
and then syncs shards automatically in the background into IndexedDB (keyed by
image content hash and verified via SHA-256, completely separate from the
service worker cache so app updates don't re-download photos, flaky connections
resume shard-by-shard, and future photo updates only fetch changed buckets),
with per-image attribution below each image and click-to-fullscreen viewing.

### 4. Offline web app / PWA bundle

```bash
npm run build:web
```

This script bundles every scraped dichotomous key in `keybase-data/` and every
multi-access key in `vicflora-data/` along with descriptions, glossary, and
bioregion maps into `web/public/data/*.json`. The `web/public/` folder is a
self-contained static site: host it from any HTTP server (for example
`npx http-server web/public`) and the app will install as a PWA, caching
everything for offline use.

### Deploying to Netlify

Netlify can build and host the PWA directly from this repository. The included
`netlify.toml` config runs `npm run build:web` and publishes `web/public`. To deploy:

1. Push the repo to GitHub/GitLab/Bitbucket.
2. In Netlify, create a new site from git and select this repo.
3. Leave the build command (`npm run build:web`) and publish directory (`web/public`) as
   configured.
4. Deploy. Netlify will regenerate the data bundle during each build.

## Keeping Data Fresh

- Re-run `node main.js multi-access` whenever VicFlora publishes new Lucid key updates.
- Refresh `keybase-list.html` with the latest HTML from KeyBase and re-run `node main.js identification` to pull new dichotomous keys.
- Existing downloads are skipped, so re-running commands only fetches new content.

## npm Scripts

```bash
npm run scrape:multi          # node main.js multi-access
npm run scrape:identification # node main.js identification
npm run scrape:all            # node main.js all
npm run fetch:descriptions    # node scripts/fetch-descriptions.js
npm run fetch:glossary        # node scripts/fetch-glossary.js
npm run fetch:bioregions      # node scripts/fetch-bioregions.js
npm run fetch:photos          # node scripts/fetch-photos.js
npm run build:web             # node scripts/build-web-data.js
npm test                      # check the web app's key logic against web/public/data
```

## License

I'm not 100% sure what VicFlora's terms of use are for their key data. I assume it falls under "text" [here](https://vicflora.rbg.vic.gov.au/pages/copyright), which would make it CC BY 4.0. All the data is pulled via public APIs and "export" buttons.

VicFlora (2025). Flora of Victoria, Royal Botanic Gardens Victoria. Available online: https://vicflora.rbg.vic.gov.au (accessed on: 18 Sep. 2025).
