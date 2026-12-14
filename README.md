<div align="center">

<a href="https://yobotn.github.io/offline-data-viewer/"><img src="og.png" alt="Offline Data Viewer: read JSON, XML, YAML, CSV, TOML, INI and .env files in your browser. Nothing is uploaded." width="820"></a>

# Offline Data Viewer

**Open sensitive data files without handing them to a server, a SaaS formatter, or an AI.**

JSON · JSON Lines · XML · YAML · CSV · TSV · TOML · INI · .properties · .env

[![Open the app](https://img.shields.io/badge/Open_the_app-yobotn.github.io-3d5afe?style=for-the-badge&logo=githubpages&logoColor=white)](https://yobotn.github.io/offline-data-viewer/)

[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)
![Dependencies: 0](https://img.shields.io/badge/dependencies-0-brightgreen)
![Network requests: blocked](https://img.shields.io/badge/network-blocked_by_CSP-critical)
![No build step](https://img.shields.io/badge/build-none-lightgrey)
![Works offline](https://img.shields.io/badge/PWA-works_offline-blueviolet)

</div>

---

## Why this exists

Every "online JSON viewer" asks you to paste your data into somebody else's page. That's fine for a public API response. It isn't fine for a customer export, a production config, a `.env` full of keys, or a log file with personal data. These days the "quick formatter" may also feed your paste to a model you never agreed to.

This viewer does the job in your own browser tab, and the page **can't** send anything anywhere. That is enforced by the browser, not just promised in a policy.

## Try it

| | |
|---|---|
| **Open the app** | https://yobotn.github.io/offline-data-viewer/ |
| JSON sample | [`?sample=json`](https://yobotn.github.io/offline-data-viewer/?sample=json) |
| YAML (Kubernetes-style) | [`?sample=yaml`](https://yobotn.github.io/offline-data-viewer/?sample=yaml) |
| CSV as a table | [`?sample=csv&view=table`](https://yobotn.github.io/offline-data-viewer/?sample=csv&view=table) |
| XML | [`?sample=xml`](https://yobotn.github.io/offline-data-viewer/?sample=xml) |
| TOML · INI · .env | [`toml`](https://yobotn.github.io/offline-data-viewer/?sample=toml) · [`ini`](https://yobotn.github.io/offline-data-viewer/?sample=ini) · [`env`](https://yobotn.github.io/offline-data-viewer/?sample=env) |

The samples are built into the page, so the links don't fetch any data.

## Features

- 🗂️ **Split-pane workspace.** The input editor sits next to the viewer. Drag the divider to resize, switch between side-by-side and stacked, or hide the input entirely. Small screens stack automatically.
- 📥 **Drop, open, paste or type.** Edits re-parse live. If you make a typo, the viewer keeps the last good result and shows you the error.
- 🌳 **Tree view.** Collapsible and colour-coded, with lazy rendering so files with hundreds of thousands of nodes stay responsive.
- 📊 **Table view.** Shows arrays of records, CSV rows, repeated XML elements and INI sections as a scrollable grid with sticky headers. Click a cell to jump to it in the tree.
- 🔎 **Search.** Matches keys, values, tag names and attributes, with next and previous navigation.
- 🆚 **Compare.** Open the Compare tab, then drop, open or paste a second file (B) to compare it with the one in the input pane (A). **Side by side** shows A and B in two columns that scroll together, with every line lined up. Two ways to compare:
  - **Data** compares meaning. Key order, indentation and `1` vs `1.0` don't count, list items are matched by their `id` (or a similar key) instead of by position, and formats can be mixed: JSON against YAML, TOML, CSV, INI or `.env`. XML compares with XML, including attributes. **Changes** lists only what differs, as a tree.
  - **Text** compares the files line by line, with real line numbers, and marks the exact characters that changed inside a line (`1.4.2` → `1.4.3` highlights just the last digit). It can ignore whitespace or case, and it also works for files that can't be parsed.
- 🙈 **Hide values.** One switch replaces every value with its type (`‹text›`, `‹number›`), on screen and when copying. Keys, structure and what changed stay visible, so you can share a screen or a diff without sharing the data.
- 🤖 **Copy for AI.** Copies a plain-text list of every change, with its JSONPath or XPath, ready to paste into an AI assistant. It goes only to your clipboard, and with Hide values on it contains no values at all.
- ⛶ **Full screen.** Give the viewer the whole screen with the button in its toolbar or <kbd>F</kbd>; <kbd>Esc</kbd> leaves.
- 🧭 **Guided tour.** New to it? Click the **?** in the header for a short tour of the screen you're on. It never starts by itself.
- 🧭 **Paths.** Click any node to get its JSONPath (`$.orders[0].total`) or XPath (`/catalog/book[2]/title`), then click again to copy it.
- 🔁 **Convert.** Save any format as pretty JSON (or pretty XML for XML). This turns YAML, CSV, TOML or `.env` into JSON without uploading anything.
- 🔢 **Exact big numbers.** Integers above 2^53 keep every digit, which matters for IDs.
- 🌗 **Light and dark themes** follow your system setting.
- ⌨️ **Keyboard-friendly.** Arrow keys walk the tree, <kbd>/</kbd> focuses search, <kbd>N</kbd> / <kbd>Shift</kbd>+<kbd>N</kbd> step through changes in Compare, <kbd>Ctrl</kbd>+<kbd>O</kbd> opens a file, and the divider moves with arrow keys.
- 📲 **Installable PWA.** Install it once and it opens with no connection. Installed on desktop Chrome or Edge, it can also be the "Open with…" app for data files.

## Supported formats

| Format | Extensions | Notes |
|---|---|---|
| JSON | `.json` `.geojson` | Native `JSON.parse`; big integers preserved |
| JSON Lines | `.jsonl` `.ndjson` | One value per line; errors report the line number |
| XML | `.xml` `.svg` `.rss` `.atom` `.xsd` `.xsl` `.plist` `.kml` `.gpx` … | Attributes, namespaces, CDATA, comments, processing instructions |
| YAML | `.yaml` `.yml` | Block and flow styles, multi-document `---`, anchors `&`/aliases `*`/merge `<<`, `\|` and `>` block scalars |
| CSV / TSV | `.csv` `.tsv` `.tab` | RFC 4180 quoting, multi-line cells, auto-detects `,` `;` `\t` `\|` |
| TOML | `.toml` | Tables, arrays of tables, inline tables, dotted keys, all string kinds, dates, hex/oct/bin |
| INI / properties | `.ini` `.cfg` `.conf` `.properties` | Sections, `;`/`#` comments, `key[]` arrays, line continuations |
| .env | `.env`, `.env.*` | `export`, quotes, inline comments, multi-line quoted values |

With **Auto-detect**, the file extension is the first guess and the content decides when there's no extension (a paste, for example). You can always force a format from the menu.

## How your data stays private

Privacy here is enforced by layers of the browser, not by promises.

| Layer | What it does |
|---|---|
| **No backend** | GitHub Pages only serves static files. There is no server code to receive anything. |
| **Content-Security-Policy** | `connect-src 'none'` blocks `fetch`, XHR, WebSocket and `sendBeacon`. `default-src 'none'` blocks loading anything from another origin. `form-action 'none'` blocks form posts. |
| **Local file reading** | Files go through the `FileReader` API straight into memory in your tab. |
| **Zero dependencies** | No CDN, fonts, analytics, cookies or third-party code. All of it is in [`app.js`](app.js) and [`parsers.js`](parsers.js), small enough to read in one sitting. |
| **Safe rendering** | Data is inserted with `textContent` only, so markup inside a file can't run as script. XML is parsed with `DOMParser`, which never fetches external entities or DTDs. |
| **Nothing persisted** | File contents never go to `localStorage`, IndexedDB, cookies or the service-worker cache. Only your layout preference is saved. **Clear** wipes it from memory; closing the tab does the same. |

### Check it yourself

1. Open DevTools → **Network**, load a file and confirm there are no requests.
2. Or switch to airplane mode / disconnect, then open a file. It still works after one visit.
3. Or go further: download the repo and open `index.html` from disk.
4. Read the CSP in [`index.html`](index.html). It's one line.

## Run it locally

No install and no build. Clone and open:

```sh
git clone https://github.com/yobotn/offline-data-viewer.git
cd offline-data-viewer
# Option 1: double-click index.html
# Option 2: serve it (enables the offline service worker on https / localhost)
python -m http.server 8000
```

Then visit `http://localhost:8000`. Host your own copy on any static host (GitHub Pages, Netlify, an internal web server, a USB stick): copy the files and you're done.

## Project layout

```
index.html            page, meta tags, CSP, JSON-LD, icon sprite
style.css             layout, split panes, themes, responsive rules
app.js                UI, tree/table/pretty views, search, layout, file handling
parsers.js            YAML, TOML, CSV/TSV, INI and .env parsers (no dependencies)
diff.js               structural diff used by the Compare view (no DOM, testable in Node)
sw.js                 service worker that caches the app shell for offline use
manifest.webmanifest  PWA manifest with file handlers
samples/              example files in every supported format
```

## Known limits

- YAML: custom tags are ignored (values are kept), and complex mapping keys (`? [a, b]`) are read as plain strings. Everyday configs (Kubernetes, Compose, CI, OpenAPI) parse fine.
- INI and `.env` values are shown as strings, the same way programs read them.
- Files above about 3 MB skip the text editor for speed (the viewer still gets the whole file). Hundreds of MB depends on your machine's memory.

## Contributing

Issues and pull requests are welcome. House rules:

1. **No network code and no third-party scripts.** That's the whole point.
2. No build step. The repo must keep working by opening `index.html`.
3. Keep parsers dependency-free, and add a sample file for any new format.

## License

[MIT](LICENSE). Use it, fork it, host it inside your company.
