# Offline Data Viewer

A JSON and XML file viewer that runs entirely in your browser. Your file is never uploaded, and no AI service, analytics, or third-party script ever sees it.

**Live:** https://yobotn.github.io/offline-data-viewer/

## Why

Sometimes you need to inspect a data file that is sensitive (customer records, configs, exports, logs) without pasting it into an online formatter or an AI chat. This tool gives you a tree view, search and paths with no server involved.

## How the data stays local

- Files are read with the browser's `FileReader` API. There is no backend; GitHub Pages only serves the four static files.
- A strict Content-Security-Policy (`connect-src 'none'`, `default-src 'none'`, `form-action 'none'`) stops the page from making any network request, so even a bug could not send your data out.
- No dependencies, CDNs, fonts, analytics or cookies. All code is in `index.html`, `style.css` and `app.js`, small enough to audit.
- Data is rendered with `textContent` only, so markup inside a file cannot run as script.
- Nothing is saved to `localStorage`, IndexedDB or the service-worker cache. **Clear** drops the data from memory, and closing the tab removes it.
- XML is parsed with `DOMParser`, which does not fetch external entities or DTDs.

For maximum isolation, download the repo (or the four files) and open `index.html` straight from disk, or turn off your network before opening a file. After one visit to the hosted page, the service worker lets it load with no connection.

## Features

- JSON, JSON Lines (`.jsonl` / `.ndjson`) and XML (attributes, namespaces, CDATA, comments, processing instructions)
- Collapsible tree with lazy rendering for large files
- Search across keys, values, tags and attributes, with next/previous navigation
- Click any node to see its path (`$.orders[0].total` or `/catalog/book[2]/title`); click the path to copy it
- Raw pretty-printed view
- Keeps integers larger than 2^53 exact in browsers that support JSON source text access
- Keyboard: arrow keys in the tree, Enter / Shift+Enter in search
- Light and dark themes

Try it with the files in [`samples/`](samples/).

## Run locally

No build step. Open `index.html` in a browser, or serve the folder:

```sh
python -m http.server 8000
```
