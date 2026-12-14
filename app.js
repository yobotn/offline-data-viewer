/* Offline Data Viewer
 * Everything runs in this tab. Files are read with FileReader; nothing is sent anywhere.
 * The page's Content-Security-Policy (connect-src 'none') blocks fetch/XHR/WebSocket as a second guard.
 * User data is inserted with textContent / createTextNode only, never innerHTML.
 * Only UI preferences (layout, pane size) are kept in localStorage; file contents never are.
 */
(() => {
  'use strict';

  const P = window.ODVParsers;
  const $ = (id) => document.getElementById(id);
  const els = {
    workspace: $('workspace'), inputPane: $('inputPane'), splitter: $('splitter'), viewPane: $('viewPane'),
    layoutBtn: $('layoutBtn'), toggleInputBtn: $('toggleInputBtn'),
    fmt: $('fmt'), file: $('file'), sampleBtn: $('sampleBtn'), sampleLink: $('sampleLink'), clearBtn: $('clearBtn'),
    dropzone: $('dropzone'), src: $('src'), dropHint: $('dropHint'), dropOverlay: $('dropOverlay'),
    bigFile: $('bigFile'), bigFileText: $('bigFileText'), editBig: $('editBig'), srcInfo: $('srcInfo'),
    search: $('search'), hits: $('hits'), prevHit: $('prevHit'), nextHit: $('nextHit'),
    expandAll: $('expandAll'), collapseAll: $('collapseAll'), saveBtn: $('saveBtn'), saveLabel: $('saveLabel'),
    meta: $('meta'), pathBar: $('pathBar'), pathText: $('pathText'), error: $('error'), errorText: $('errorText'),
    empty: $('empty'), tree: $('tree'), table: $('table'), text: $('text'),
    compare: $('compare'), treeTools: $('treeTools'), cmpTools: $('cmpTools'), cmpInfo: $('cmpInfo'),
    cmpModeSide: $('cmpModeSide'), cmpModeTree: $('cmpModeTree'), cmpMask: $('cmpMask'), cmpCopy: $('cmpCopy'), cmpCopyLabel: $('cmpCopyLabel'),
    fsBtn: $('fsBtn'), tourBtn: $('tourBtn'), tourLink: $('tourLink'),
    cmpByData: $('cmpByData'), cmpByText: $('cmpByText'), cmpLayoutSeg: $('cmpLayoutSeg'), cmpWs: $('cmpWs'), cmpCase: $('cmpCase'),
    cmpSide: $('cmpSide'), sideBody: $('sideBody'), sideAName: $('sideAName'), sideBName: $('sideBName'),
    cmpAName: $('cmpAName'), cmpBName: $('cmpBName'), cmpStats: $('cmpStats'),
    cmpOnly: $('cmpOnly'), cmpPrev: $('cmpPrev'), cmpNext: $('cmpNext'), cmpEdit: $('cmpEdit'), cmpSwap: $('cmpSwap'), cmpClear: $('cmpClear'),
    cmpLoad: $('cmpLoad'), cmpFile: $('cmpFile'), cmpFmt: $('cmpFmt'), cmpGo: $('cmpGo'), cmpCancel: $('cmpCancel'), cmpSrc: $('cmpSrc'),
    cmpErr: $('cmpErr'), cmpErrText: $('cmpErrText'), cmpNote: $('cmpNote'), cmpTree: $('cmpTree'), cmpDrop: $('cmpDrop'),
  };

  const CHUNK = 500;              // tree children rendered per batch
  const TABLE_CHUNK = 500;        // table rows per batch
  const EXPAND_BUDGET = 20000;    // max nodes opened by "Expand all"
  const BIG_TEXT = 3 * 1024 * 1024; // above this, the source is not put in the editor by default
  const LIVE_LIMIT = 1024 * 1024; // above this, typing doesn't re-parse on every pause

  const FORMATS = {
    json: 'JSON', jsonl: 'JSON Lines', xml: 'XML', yaml: 'YAML', csv: 'CSV', tsv: 'TSV', toml: 'TOML', ini: 'INI', env: '.env',
  };
  const EXT = {
    json: 'json', geojson: 'json', webmanifest: 'json', jsonl: 'jsonl', ndjson: 'jsonl',
    xml: 'xml', svg: 'xml', xsd: 'xml', xsl: 'xml', xslt: 'xml', rss: 'xml', atom: 'xml', plist: 'xml', kml: 'xml', gpx: 'xml', xhtml: 'xml', csproj: 'xml', config: 'xml',
    yaml: 'yaml', yml: 'yaml', csv: 'csv', tsv: 'tsv', tab: 'tsv', toml: 'toml',
    ini: 'ini', cfg: 'ini', conf: 'ini', properties: 'ini', env: 'env',
  };

  let doc = null;       // { format, root, count }
  let srcText = '';     // the full source text (may be larger than what the editor shows)
  let srcName = '';     // file name or "pasted text"
  let editorDetached = false; // true when a big file is loaded but not shown in the editor
  let query = '';
  let hits = [];
  let hitIdx = -1;
  let selected = null;
  let view = 'tree';
  let tableNode = null;

  // Compare: B is held in memory only, like A. Never written to storage.
  let cmpText = '';      // full text of B
  let cmpName = '';
  let cmpDoc = null;     // { format, root, count } for B
  let cmpRoot = null;    // diff tree (see diff.js)
  let cmpMsg = '';       // why there is no diff (e.g. XML vs JSON)
  let cmpStale = true;   // A or B changed since the diff was computed
  let cmpEditing = false; // showing the B loader over existing results
  let cmpRendered = null; // the diff tree currently in the DOM
  let cmpChanges = [];   // add/del/chg diff nodes in document order
  let cmpIdx = -1;
  let cmpSel = null;
  let onlyChanges = true;   // "Changes" (tree) mode: hide unchanged siblings
  let sideOnly = false;     // side-by-side mode: fold runs of unchanged lines
  let cmpMode = 'side';     // 'side' | 'tree'
  let cmpMask = false;      // Hide values: show types instead of values, on screen and when copying
  let sideRows = [];        // flat list of aligned rows for the side-by-side view
  let sideIndex = new Map(); // diff node -> first row index
  let sideBuilt = null;
  let cmpBy = 'data';       // 'data': compare meaning | 'text': compare the files line by line
  let textWs = false;       // text mode: ignore whitespace
  let textCase = false;     // text mode: ignore case
  let txt = null;           // text diff: { A, B, ops, hunks, add, del, chg }
  let txtRowOfOp = new Map();
  let txtGapsOpen = new Set();
  let txtSel = null;        // selected op index in text mode
  let cmpParseErr = '';     // why B could not be read as data
  let cmpOfferText = false; // the data comparison is impossible; suggest text

  /* ====================== Model ======================
   * node: { k: key/tag, t: type, v: primitive value, c: children[], a: attrs[[name,val]], p: parent, i: index,
   *         open, el, box, shown }
   * JSON-like types: obj, arr, str, num, bool, null
   * XML types: doc, el, text, cdata, comment, pi, doctype
   */
  const RawNum = P.RawNum;

  function parseJSONText(text) {
    // Keep integers beyond 2^53 exact using the reviver's source text where supported.
    return JSON.parse(text, (key, val, ctx) => {
      if (typeof val === 'number' && ctx && typeof ctx.source === 'string' && String(val) !== ctx.source && /^-?\d+$/.test(ctx.source)) {
        return new RawNum(ctx.source);
      }
      return val;
    });
  }

  function toModel(val, key, parent, index) {
    const n = { k: key, p: parent, i: index };
    if (val instanceof RawNum) { n.t = 'num'; n.v = val.s; }
    else if (Array.isArray(val)) { n.t = 'arr'; n.c = val.map((x, i) => toModel(x, i, n, i)); }
    else if (val === null || val === undefined) { n.t = 'null'; n.v = 'null'; }
    else if (typeof val === 'object') {
      n.t = 'obj'; n.c = [];
      let i = 0;
      for (const k of Object.keys(val)) n.c.push(toModel(val[k], k, n, i++));
    }
    else if (typeof val === 'string') { n.t = 'str'; n.v = val; }
    else if (typeof val === 'number') { n.t = 'num'; n.v = String(val); }
    else if (typeof val === 'boolean') { n.t = 'bool'; n.v = String(val); }
    else { n.t = 'str'; n.v = String(val); }
    return n;
  }

  function xmlToModel(dom, parent, index) {
    const n = { p: parent, i: index };
    switch (dom.nodeType) {
      case 1: {
        n.t = 'el'; n.k = dom.nodeName;
        n.a = Array.from(dom.attributes, (at) => [at.name, at.value]);
        n.c = [];
        let i = 0;
        for (const ch of dom.childNodes) {
          if (ch.nodeType === 3 && !ch.nodeValue.trim()) continue;
          const m = xmlToModel(ch, n, i);
          if (m) { n.c.push(m); i++; }
        }
        return n;
      }
      case 3: n.t = 'text'; n.v = dom.nodeValue.trim(); return n;
      case 4: n.t = 'cdata'; n.v = dom.nodeValue; return n;
      case 7: n.t = 'pi'; n.k = dom.target; n.v = dom.data; return n;
      case 8: n.t = 'comment'; n.v = dom.nodeValue.trim(); return n;
      case 10: n.t = 'doctype'; n.v = dom.name; return n;
      case 9: {
        n.t = 'doc'; n.c = [];
        let i = 0;
        for (const ch of dom.childNodes) { const m = xmlToModel(ch, n, i); if (m) { n.c.push(m); i++; } }
        return n;
      }
      default: return null;
    }
  }

  function parseXMLText(text) {
    // DOMParser never fetches external DTDs/entities and never runs scripts in the parsed document.
    // Leading blank lines/spaces before "<?xml ...?>" are technically invalid, but common in real files
    // (exports, copy/paste). Strip them so the declaration is at the start, as browsers expect.
    const d = new DOMParser().parseFromString(text.trimStart(), 'application/xml');
    const err = d.getElementsByTagName('parsererror')[0];
    if (err) throw new Error('XML: ' + err.textContent.replace(/^This page contains the following errors:/, '').replace(/Below is a rendering.*$/s, '').trim());
    return xmlToModel(d, null, 0);
  }

  /* ====================== Parsing & detection ====================== */
  function parseAs(fmt, text) {
    switch (fmt) {
      case 'json': return toModel(parseJSONText(text), null, null, 0);
      case 'jsonl': {
        const lines = text.split(/\r?\n/);
        const out = [];
        lines.forEach((l, i) => {
          if (!l.trim()) return;
          try { out.push(parseJSONText(l)); } catch (e) { throw new Error(`JSON Lines: line ${i + 1}: ${e.message}`); }
        });
        return toModel(out, null, null, 0);
      }
      case 'xml': return parseXMLText(text);
      case 'yaml': return toModel(P.parseYAML(text), null, null, 0);
      case 'csv': return toModel(P.parseCSV(text), null, null, 0);
      case 'tsv': return toModel(P.parseCSV(text, '\t'), null, null, 0);
      case 'toml': return toModel(P.parseTOML(text), null, null, 0);
      case 'ini': return toModel(P.parseINI(text), null, null, 0);
      case 'env': return toModel(P.parseEnv(text), null, null, 0);
    }
    throw new Error('Unknown format');
  }

  function candidates(text, name) {
    const ext = (/\.([A-Za-z0-9]+)$/.exec(name || '') || [])[1];
    const byName = /^\.env(\.|$)/i.test(name || '') ? 'env' : ext && EXT[ext.toLowerCase()];
    const sniffed = sniff(text);
    // The file name is the first guess; content sniffing is the fallback (useful after editing).
    return byName ? [byName, ...sniffed.filter((f) => f !== byName)] : sniffed;
  }

  function sniff(text) {
    const t = text.trimStart();
    if (t[0] === '<') return ['xml'];
    if (t[0] === '{') return ['json', 'jsonl', 'yaml'];
    if (t[0] === '[') {
      const sectiony = /^\[[\w.\- "']+\]\s*(#.*)?\r?\n/.test(t);
      return sectiony ? ['toml', 'ini', 'json', 'yaml'] : ['json', 'jsonl', 'yaml', 'toml', 'ini'];
    }
    const lines = t.split(/\r?\n/).filter((l) => l.trim() && !/^\s*[#;]/.test(l)).slice(0, 30);
    if (!lines.length) return ['yaml'];
    if (lines.every((l) => /^(export\s+)?[A-Za-z_][\w.]*=/.test(l))) return ['env', 'ini', 'toml'];
    if (lines.filter((l) => /^\s*[\w."'-]+\s*=\s*\S/.test(l)).length >= lines.length * 0.6) return ['toml', 'ini', 'env'];
    if (lines.some((l) => /^\s*(- |[^\s,;\t][^,;\t]*?:(\s|$))/.test(l)) && !looksDelimited(lines)) return ['yaml', 'csv'];
    if (looksDelimited(lines)) return lines[0].includes('\t') ? ['tsv', 'csv', 'yaml'] : ['csv', 'yaml'];
    return ['yaml', 'csv'];
  }

  function looksDelimited(lines) {
    if (lines.length < 2) return false;
    const d = P.detectDelimiter(lines.join('\n'));
    const count = (l) => { let n = 0, q = false; for (const ch of l) { if (ch === '"') q = !q; else if (ch === d && !q) n++; } return n; };
    const c0 = count(lines[0]);
    return c0 > 0 && lines.slice(1, 10).every((l) => count(l) === c0);
  }

  function parse(text, name, forced) {
    const body = text.replace(/^﻿/, '');
    if (!body.trim()) return null;
    if (forced !== 'auto') return { format: forced, root: parseAs(forced, body) };
    const list = candidates(body, name);
    let firstErr = null;
    for (const f of list) {
      try {
        const root = parseAs(f, body);
        // YAML accepts almost any text as a single plain string; that is not a useful auto-detect result.
        if (f === 'yaml' && list.length > 1 && (root.t === 'str' || root.t === 'num')) continue;
        return { format: f, root };
      } catch (e) { if (!firstErr) firstErr = e; }
    }
    throw firstErr || new Error('Could not detect the format. Pick one from the format menu.');
  }

  function countNodes(n) {
    let c = 1;
    if (n.c) for (const ch of n.c) c += countNodes(ch);
    return c;
  }

  /* ====================== Paths ====================== */
  const IDENT = /^[A-Za-z_$][\w$]*$/;
  function pathOf(n, fmt) {
    const parts = [];
    if ((fmt || doc.format) === 'xml') {
      for (let x = n; x && x.t !== 'doc'; x = x.p) {
        if (x.t === 'attr') parts.unshift('@' + x.k);
        else if (x.t === 'el') {
          const sibs = x.p ? x.p.c.filter((s) => s.t === 'el' && s.k === x.k) : [x];
          parts.unshift(sibs.length > 1 ? `${x.k}[${sibs.indexOf(x) + 1}]` : x.k);
        } else if (x.t === 'text' || x.t === 'cdata') parts.unshift('text()');
        else if (x.t === 'comment') parts.unshift('comment()');
        else parts.unshift(x.t + '()');
      }
      return '/' + parts.join('/');
    }
    for (let x = n; x && x.p; x = x.p) {
      if (x.p.t === 'arr') parts.unshift(`[${x.k}]`);
      else parts.unshift(IDENT.test(x.k) ? '.' + x.k : `[${JSON.stringify(x.k)}]`);
    }
    return '$' + parts.join('');
  }

  /* ====================== Tree rendering ====================== */
  function span(cls, text) {
    const s = document.createElement('span');
    if (cls) s.className = cls;
    if (text != null) appendHL(s, String(text));
    return s;
  }

  function appendHL(parent, text) {
    if (!query) { parent.appendChild(document.createTextNode(text)); return; }
    const lower = text.toLowerCase();
    let pos = 0, at;
    while ((at = lower.indexOf(query, pos)) !== -1) {
      if (at > pos) parent.appendChild(document.createTextNode(text.slice(pos, at)));
      const m = document.createElement('mark');
      m.textContent = text.slice(at, at + query.length);
      parent.appendChild(m);
      pos = at + query.length;
    }
    if (pos < text.length) parent.appendChild(document.createTextNode(text.slice(pos)));
  }

  const isContainer = (n) => !!(n.c && n.c.length);

  function summary(n) {
    const len = n.c ? n.c.length : 0;
    if (n.t === 'arr') return `[${len} item${len === 1 ? '' : 's'}]`;
    if (n.t === 'obj') return `{${len} key${len === 1 ? '' : 's'}}`;
    if (n.t === 'doc') return 'document';
    return `${len} child${len === 1 ? '' : 'ren'}`;
  }

  function renderLine(n) {
    const line = document.createElement('div');
    line.className = 'line';
    line.setAttribute('role', 'treeitem');
    if (isContainer(n)) line.setAttribute('aria-expanded', n.open ? 'true' : 'false');
    line._node = n;
    const tog = span('tog' + (isContainer(n) ? '' : ' leaf'), isContainer(n) ? (n.open ? '▼' : '▶') : ' ');
    tog.dataset.tog = '1';
    line.appendChild(tog);
    if (doc.format === 'xml') renderXMLLine(line, n); else renderJSONLine(line, n);
    if (n === selected) line.classList.add('selected');
    return line;
  }

  function renderJSONLine(line, n) {
    if (n.p) {
      if (n.p.t === 'arr') line.appendChild(span('p', n.k));
      else line.appendChild(span('k', JSON.stringify(n.k)));
      line.appendChild(span('p', ': '));
    }
    switch (n.t) {
      case 'obj': case 'arr': line.appendChild(span('summary', summary(n))); break;
      case 'str': line.appendChild(span('s', JSON.stringify(n.v))); break;
      case 'num': line.appendChild(span('n', n.v)); break;
      case 'bool': line.appendChild(span('b', n.v)); break;
      case 'null': line.appendChild(span('z', 'null')); break;
    }
  }

  function renderXMLLine(line, n) {
    switch (n.t) {
      case 'doc': line.appendChild(span('summary', 'XML document')); return;
      case 'text': line.appendChild(span('s', n.v)); return;
      case 'cdata': line.appendChild(span('p', '<![CDATA[')); line.appendChild(span('s', n.v)); line.appendChild(span('p', ']]>')); return;
      case 'comment': line.appendChild(span('z', `<!-- ${n.v} -->`)); return;
      case 'pi': line.appendChild(span('z', `<?${n.k} ${n.v}?>`)); return;
      case 'doctype': line.appendChild(span('z', `<!DOCTYPE ${n.v}>`)); return;
    }
    line.appendChild(span('p', '<'));
    line.appendChild(span('t', n.k));
    for (const [an, av] of n.a) {
      line.appendChild(document.createTextNode(' '));
      line.appendChild(span('a', an));
      line.appendChild(span('p', '="'));
      line.appendChild(span('s', av));
      line.appendChild(span('p', '"'));
    }
    if (n.c.length === 0) { line.appendChild(span('p', ' />')); return; }
    line.appendChild(span('p', '>'));
    const only = n.c.length === 1 && (n.c[0].t === 'text' || n.c[0].t === 'cdata') ? n.c[0] : null;
    if (only && !n.open) {
      line.appendChild(span('s', only.v));
      line.appendChild(span('p', '</'));
      line.appendChild(span('t', n.k));
      line.appendChild(span('p', '>'));
    } else if (!n.open) line.appendChild(span('summary', ' ' + summary(n)));
  }

  function renderNode(n) {
    const wrap = document.createElement('div');
    wrap.className = 'node';
    n.el = renderLine(n);
    wrap.appendChild(n.el);
    n.box = null; n.shown = 0;
    if (isContainer(n)) {
      n.box = document.createElement('div');
      n.box.setAttribute('role', 'group');
      wrap.appendChild(n.box);
      if (n.open) renderChildren(n); else n.box.hidden = true;
    }
    return wrap;
  }

  function renderChildren(n, upTo) {
    const target = Math.min(n.c.length, Math.max(upTo || 0, n.shown + CHUNK));
    const old = n.box.lastChild;
    if (old && old.classList && old.classList.contains('more')) old.remove();
    const frag = document.createDocumentFragment();
    for (let i = n.shown; i < target; i++) frag.appendChild(renderNode(n.c[i]));
    n.shown = target;
    if (n.shown < n.c.length) {
      const more = document.createElement('div');
      more.className = 'more';
      more.textContent = `Show ${Math.min(CHUNK, n.c.length - n.shown)} more (${(n.c.length - n.shown).toLocaleString()} remaining)`;
      more._more = n;
      frag.appendChild(more);
    }
    n.box.appendChild(frag);
  }

  function refreshLine(n) {
    if (!n.el) return;
    const fresh = renderLine(n);
    n.el.replaceWith(fresh);
    n.el = fresh;
    markCurrentHit();
  }

  function setOpen(n, open) {
    if (!isContainer(n) || !!n.open === open) return;
    n.open = open;
    if (!n.el) return;
    if (open) { if (n.shown === 0) renderChildren(n); n.box.hidden = false; }
    else n.box.hidden = true;
    refreshLine(n);
  }

  function renderTree() {
    els.tree.textContent = '';
    if (!doc) return;
    els.tree.appendChild(renderNode(doc.root));
    markCurrentHit();
  }

  function reveal(n) {
    const chain = [];
    for (let x = n.p; x; x = x.p) chain.unshift(x);
    for (const a of chain) if (!a.open) setOpen(a, true);
    for (let x = n; x.p; x = x.p) if (x.p.shown <= x.i) renderChildren(x.p, x.i + 1);
  }

  function select(n, opts) {
    if (selected && selected.el) selected.el.classList.remove('selected');
    selected = n;
    if (n && n.el) n.el.classList.add('selected');
    updatePathBar();
    if (view === 'table' && !(opts && opts.fromTable)) renderTable();
  }

  function updatePathBar() {
    let p = null, note = '';
    if (view === 'compare' && cmpBy === 'text') {
      const o = txt && txtSel != null ? txt.ops[txtSel] : null;
      if (o) p = [o.a != null ? `A line ${o.a + 1}` : '', o.b != null ? `B line ${o.b + 1}` : ''].filter(Boolean).join(' · ');
    } else if (view === 'compare') {
      const d = cmpSel;
      if (d && doc && cmpDoc) {
        if (d.a) p = pathOf(d.a, doc.format);
        else { p = pathOf(d.b, cmpDoc.format); note = '  (in B)'; }
      }
    } else if (selected) p = pathOf(selected);
    els.pathBar._path = p;
    els.pathText.textContent = p ? p + note : (view === 'compare' ? (cmpBy === 'text' ? 'Select a line to see where it is' : 'Select a difference to see its path') : 'Select a node to see its path');
    els.pathBar.disabled = !p;
  }

  /* ====================== Table view ====================== */
  function isTabular(n) {
    if (!n || !n.c || !n.c.length) return false;
    if (n.t === 'arr') return true;
    if (n.t === 'obj') return n.c.every((c) => c.t === 'obj' || c.t === 'arr');
    if (n.t === 'el') return n.c.filter((c) => c.t === 'el').length > 1;
    return false;
  }

  function findTableNode() {
    for (let x = selected; x; x = x.p) if (isTabular(x)) return x;
    if (!doc) return null;
    // Breadth-first: the shallowest tabular node.
    const q = [doc.root];
    let seen = 0;
    while (q.length && seen < 5000) {
      const n = q.shift(); seen++;
      if (isTabular(n)) return n;
      if (n.c) q.push(...n.c);
    }
    return null;
  }

  function cellValue(n) {
    if (!n) return { cls: 'z', text: '' };
    switch (n.t) {
      case 'str': return { cls: 's', text: n.v };
      case 'num': return { cls: 'n', text: n.v };
      case 'bool': return { cls: 'b', text: n.v };
      case 'null': return { cls: 'z', text: 'null' };
      case 'text': case 'cdata': return { cls: 's', text: n.v };
      case 'el': {
        const only = n.c.length === 1 && (n.c[0].t === 'text' || n.c[0].t === 'cdata') ? n.c[0] : null;
        if (only) return { cls: 's', text: only.v };
        if (!n.c.length) return { cls: 'z', text: '' };
        return { cls: 'summary', text: summary(n) };
      }
      default: return { cls: 'summary', text: summary(n) };
    }
  }

  function rowCells(row) {
    // Returns a Map(column -> node) for a row node.
    const m = new Map();
    if (row.t === 'obj' || row.t === 'arr') for (const c of row.c) m.set(String(c.k), c);
    else if (row.t === 'el') {
      for (const [an, av] of row.a) m.set('@' + an, { t: 'str', v: av, k: '@' + an, p: row, attr: true });
      for (const c of row.c) if (c.t === 'el' && !m.has(c.k)) m.set(c.k, c);
      const txt = row.c.find((c) => c.t === 'text' || c.t === 'cdata');
      if (txt && row.c.length === 1) m.set('#text', txt);
    } else m.set('value', row);
    return m;
  }

  function renderTable(more) {
    const wrap = els.table;
    if (!more) {
      wrap.textContent = '';
      tableNode = findTableNode();
      wrap._shown = 0;
    }
    if (!tableNode) {
      const p = document.createElement('p');
      p.className = 'table-note';
      p.textContent = doc ? 'No table-shaped data here. Select an array, or an object whose values are objects.' : '';
      wrap.appendChild(p);
      return;
    }
    const rows = tableNode.t === 'el' ? tableNode.c.filter((c) => c.t === 'el') : tableNode.c;
    const keyed = tableNode.t === 'obj';
    let table = wrap.querySelector('table');
    let tbody;
    if (!table) {
      // Column order: first-seen across the first rows.
      const cols = [];
      const seen = new Set();
      for (const r of rows.slice(0, 2000)) {
        for (const k of rowCells(r).keys()) if (!seen.has(k)) { seen.add(k); cols.push(k); if (cols.length >= 300) break; }
        if (cols.length >= 300) break;
      }
      wrap._cols = cols;
      const note = document.createElement('div');
      note.className = 'table-note';
      note.textContent = `${pathOf(tableNode)} · ${rows.length.toLocaleString()} rows × ${cols.length} columns`;
      wrap.appendChild(note);
      table = document.createElement('table');
      const thead = table.createTHead();
      const hr = thead.insertRow();
      const th0 = document.createElement('th'); th0.className = 'rownum'; th0.textContent = keyed ? 'key' : '#'; hr.appendChild(th0);
      for (const c of cols) { const th = document.createElement('th'); appendHL(th, c); th.title = c; hr.appendChild(th); }
      tbody = table.createTBody();
      wrap.appendChild(table);
    } else tbody = table.tBodies[0];

    const old = wrap.querySelector('.more'); if (old) old.remove();
    const cols = wrap._cols;
    const end = Math.min(rows.length, wrap._shown + TABLE_CHUNK);
    const frag = document.createDocumentFragment();
    for (let i = wrap._shown; i < end; i++) {
      const r = rows[i];
      const cells = rowCells(r);
      const tr = document.createElement('tr');
      const td0 = document.createElement('td'); td0.className = 'rownum';
      appendHL(td0, keyed ? String(r.k) : String(i)); tr.appendChild(td0);
      for (const c of cols) {
        const td = document.createElement('td');
        const node = cells.get(c);
        const v = cellValue(node);
        if (v.text) { const s = span(v.cls, v.text); td.appendChild(s); td.title = v.text.length > 60 ? v.text.slice(0, 500) : ''; }
        if (node && !node.attr) { td.className = 'cell'; td._node = node; }
        tr.appendChild(td);
      }
      frag.appendChild(tr);
    }
    tbody.appendChild(frag);
    wrap._shown = end;
    if (end < rows.length) {
      const m = document.createElement('div');
      m.className = 'more';
      m.textContent = `Show ${Math.min(TABLE_CHUNK, rows.length - end)} more rows (${(rows.length - end).toLocaleString()} remaining)`;
      wrap.appendChild(m);
    }
  }

  /* ====================== Search ====================== */
  function nodeMatches(n) {
    const q = query;
    if (n.k != null && String(n.k).toLowerCase().includes(q)) return true;
    if (n.v != null && String(n.v).toLowerCase().includes(q)) return true;
    if (n.a) for (const [an, av] of n.a) if (an.toLowerCase().includes(q) || av.toLowerCase().includes(q)) return true;
    return false;
  }

  function runSearch() {
    query = els.search.value.trim().toLowerCase();
    hits = []; hitIdx = -1;
    if (query && doc) {
      const stack = [doc.root];
      while (stack.length) {
        const n = stack.pop();
        if (nodeMatches(n)) hits.push(n);
        if (n.c) for (let i = n.c.length - 1; i >= 0; i--) stack.push(n.c[i]);
      }
    }
    renderTree();
    if (view === 'table') renderTable();
    if (hits.length) gotoHit(0); else updateHitLabel();
  }

  function updateHitLabel() {
    els.hits.textContent = query ? (hits.length ? `${hitIdx + 1}/${hits.length.toLocaleString()}` : 'none') : '';
  }

  function markCurrentHit() {
    els.tree.querySelectorAll('mark.cur').forEach((e) => e.classList.remove('cur'));
    const n = hits[hitIdx];
    if (n && n.el) n.el.querySelectorAll('mark').forEach((m) => m.classList.add('cur'));
  }

  function gotoHit(i) {
    if (!hits.length) return;
    if (view !== 'tree') setView('tree');
    hitIdx = (i + hits.length) % hits.length;
    const n = hits[hitIdx];
    reveal(n);
    select(n);
    markCurrentHit();
    updateHitLabel();
    if (n.el) n.el.scrollIntoView({ block: 'center' });
  }

  /* ====================== Pretty output ====================== */
  function toJSON(n, ind) {
    const pad = '  '.repeat(ind), pad1 = '  '.repeat(ind + 1);
    switch (n.t) {
      case 'obj': return n.c.length ? '{\n' + n.c.map((c) => pad1 + JSON.stringify(c.k) + ': ' + toJSON(c, ind + 1)).join(',\n') + '\n' + pad + '}' : '{}';
      case 'arr': return n.c.length ? '[\n' + n.c.map((c) => pad1 + toJSON(c, ind + 1)).join(',\n') + '\n' + pad + ']' : '[]';
      case 'str': return JSON.stringify(n.v);
      case 'num': return /^-?(\d|Infinity)/.test(n.v) && n.v !== 'Infinity' && n.v !== '-Infinity' ? n.v : 'null';
      default: return n.v;
    }
  }

  const escXML = (s, attr) => {
    s = s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return attr ? s.replace(/"/g, '&quot;') : s;
  };
  function toXML(n, ind) {
    const pad = '  '.repeat(ind);
    switch (n.t) {
      case 'doc': return n.c.map((c) => toXML(c, 0)).join('\n');
      case 'text': return pad + escXML(n.v);
      case 'cdata': return pad + '<![CDATA[' + n.v + ']]>';
      case 'comment': return pad + '<!-- ' + n.v + ' -->';
      case 'pi': return pad + '<?' + n.k + ' ' + n.v + '?>';
      case 'doctype': return pad + '<!DOCTYPE ' + n.v + '>';
    }
    const attrs = n.a.map(([k, v]) => ` ${k}="${escXML(v, true)}"`).join('');
    if (!n.c.length) return `${pad}<${n.k}${attrs}/>`;
    if (n.c.length === 1 && n.c[0].t === 'text') return `${pad}<${n.k}${attrs}>${escXML(n.c[0].v)}</${n.k}>`;
    return `${pad}<${n.k}${attrs}>\n` + n.c.map((c) => toXML(c, ind + 1)).join('\n') + `\n${pad}</${n.k}>`;
  }

  const pretty = () => (doc ? (doc.format === 'xml' ? toXML(doc.root, 0) : toJSON(doc.root, 0)) : '');

  /* ====================== Views ====================== */
  function setView(v) {
    view = v;
    document.querySelectorAll('.tab').forEach((t) => {
      const on = t.dataset.view === v;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    const cmp = v === 'compare';
    els.treeTools.hidden = cmp;
    els.cmpTools.hidden = !cmp;
    els.meta.hidden = cmp;
    if (!cmp) els.cmpInfo.hidden = true;
    queueFit();
    refreshTools();
    updatePathBar();
    showBody();
  }

  function showBody() {
    const has = !!doc;
    const cmp = view === 'compare';
    els.empty.hidden = cmp || has || !els.error.hidden;
    els.tree.hidden = !has || view !== 'tree';
    els.table.hidden = !has || view !== 'table';
    els.text.hidden = !has || view !== 'text';
    els.compare.hidden = !cmp;
    if (cmp) renderCompare();
    if (!has) return;
    if (view === 'text') els.text.textContent = pretty();
    if (view === 'table') renderTable();
  }

  function updateMeta() {
    if (!doc) { els.meta.textContent = ''; return; }
    const size = new Blob([srcText]).size;
    els.meta.textContent = `${srcName || 'Untitled'} · ${FORMATS[doc.format]} · ${fmtSize(size)} · ${doc.count.toLocaleString()} nodes`;
    els.saveLabel.textContent = doc.format === 'xml' ? 'Save XML' : (doc.format === 'json' ? 'Save JSON' : 'Save as JSON');
  }

  function refreshTools() {
    const has = !!doc, cmp = view === 'compare';
    [els.search, els.prevHit, els.nextHit].forEach((b) => { b.disabled = !has || cmp; });
    [els.expandAll, els.collapseAll].forEach((b) => { b.disabled = cmp ? !cmpRoot : !has; });
    els.saveBtn.disabled = !has;
  }

  /* ====================== Load / parse cycle ====================== */
  function fmtSize(b) {
    if (b < 1024) return b + ' B';
    if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
    return (b / 1048576).toFixed(1) + ' MB';
  }

  function collectOpenPaths() {
    if (!doc || doc.count > 50000) return null;
    const set = new Set();
    const walk = (n) => { if (n.open) { set.add(pathOf(n)); if (n.c) n.c.forEach(walk); } };
    walk(doc.root);
    return set;
  }

  function reparse(opts) {
    const keep = opts && opts.keepOpen ? collectOpenPaths() : null;
    const prevSel = opts && opts.keepOpen && selected && doc ? pathOf(selected) : null;
    selected = null; hits = []; hitIdx = -1;
    cmpStale = true;
    els.error.hidden = true; els.errorText.textContent = '';
    let parsed = null;
    try {
      parsed = parse(srcText, srcName, els.fmt.value);
    } catch (e) {
      els.errorText.textContent = e.message;
      els.error.hidden = false;
    }
    if (!parsed) {
      if (!els.error.hidden && doc && opts && opts.keepOpen) {
        // Keep showing the last good result while the user is mid-edit.
        showBody(); return;
      }
      doc = null;
      renderTree(); els.table.textContent = ''; els.text.textContent = '';
      updateMeta(); refreshTools(); select(null); showBody();
      return;
    }
    doc = { format: parsed.format, root: parsed.root, count: countNodes(parsed.root) };
    if (keep) {
      const walk = (n) => { if (keep.has(pathOf(n))) { n.open = true; if (n.c) n.c.forEach(walk); } };
      doc.root.open = true;
      walk(doc.root);
    } else {
      doc.root.open = true;
      if (doc.root.c && doc.root.c.length <= 100) for (const c of doc.root.c) {
        if (c.c && c.c.length <= 100) c.open = true;
        if (doc.root.t === 'doc' && c.t === 'el' && c.c) for (const g of c.c.slice(0, 50)) if (g.c && g.c.length <= 50) g.open = true;
      }
    }
    updateMeta(); refreshTools();
    if (query) runSearch(); else renderTree();
    if (prevSel) {
      const find = (n) => { if (pathOf(n) === prevSel) return n; if (n.open && n.c) for (const c of n.c) { const r = find(c); if (r) return r; } return null; };
      const n = find(doc.root);
      if (n) { reveal(n); select(n); }
    }
    showBody();
  }

  function setSource(text, name) {
    srcText = text;
    srcName = name;
    if (text.length > BIG_TEXT) {
      editorDetached = true;
      els.src.value = '';
      els.bigFileText.textContent = `${name} (${fmtSize(new Blob([text]).size)}) is loaded. The text editor is hidden for speed; the viewer has the full file.`;
      els.bigFile.hidden = false;
    } else {
      editorDetached = false;
      els.src.value = text;
      els.bigFile.hidden = true;
    }
    updateSrcInfo();
    reparse();
    // Show the top of the tree for a new document.
    els.tree.scrollTop = 0;
  }

  function updateSrcInfo() {
    const len = srcText.length;
    els.dropHint.hidden = len > 0 || editorDetached;
    els.clearBtn.disabled = len === 0;
    if (!len) { els.srcInfo.textContent = 'Empty'; return; }
    let lines = 1;
    if (len < 20 * 1024 * 1024) lines = splitLinesCount(srcText);
    els.srcInfo.textContent = `${srcName ? srcName + ' · ' : ''}${lines.toLocaleString()} lines · ${len.toLocaleString()} chars`;
  }

  function clearAll() {
    srcText = ''; srcName = ''; doc = null; selected = null; hits = []; hitIdx = -1; query = ''; tableNode = null;
    editorDetached = false;
    els.src.value = ''; els.search.value = ''; els.hits.textContent = '';
    els.bigFile.hidden = true;
    els.tree.textContent = ''; els.table.textContent = ''; els.text.textContent = '';
    els.error.hidden = true; els.errorText.textContent = '';
    els.fmt.value = 'auto';
    clearB();
    select(null); updateMeta(); updateSrcInfo(); refreshTools(); showBody();
  }

  function readFile(f, intoB) {
    if (!f) return;
    const r = new FileReader();
    r.onload = () => {
      if (intoB) { els.cmpFmt.value = 'auto'; loadB(String(r.result), f.name); return; }
      els.fmt.value = 'auto';
      setSource(String(r.result), f.name);
    };
    r.onerror = () => {
      if (intoB) { showCmpError('Could not read the file.'); return; }
      els.errorText.textContent = 'Could not read the file.'; els.error.hidden = false; showBody();
    };
    r.readAsText(f);
  }

  /* ====================== Compare ====================== */
  const GLYPH = { eq: ' ', add: '+', del: '−', chg: '~', mod: '~' };
  const KIND_LABEL = { add: 'added in B', del: 'removed from A', chg: 'changed', mod: 'changed inside' };

  function showCmpError(msg) {
    els.cmpErrText.textContent = msg || '';
    els.cmpErr.hidden = !msg;
  }

  function setB(text, name) {
    cmpText = text; cmpName = name; cmpDoc = null;
    let err = '';
    try {
      const parsed = parse(text, name, els.cmpFmt.value);
      if (parsed) cmpDoc = { format: parsed.format, root: parsed.root, count: countNodes(parsed.root) };
    } catch (e) { err = e.message; }
    cmpParseErr = err;
    showCmpError('');
    cmpStale = true;
  }

  function loadB(text, name) {
    els.cmpSrc.value = text.length <= BIG_TEXT ? text : '';
    els.cmpSrc.placeholder = text.length <= BIG_TEXT ? '…or paste B here' : `${name} is loaded (too large to show here). Paste to replace it.`;
    setB(text, name);
    cmpEditing = !text.trim();
    if (view === 'compare') renderCompare();
  }

  function compareFromText() {
    const text = els.cmpSrc.value;
    if (!text.trim()) { showCmpError('Paste the text of B first, or open a file.'); return; }
    setB(text, 'pasted text');
    cmpEditing = false;
    renderCompare();
  }

  function clearB() {
    cmpText = ''; cmpName = ''; cmpDoc = null; cmpRoot = null; cmpRendered = null; cmpMsg = '';
    sideBuilt = null; sideRows = []; sideIndex = new Map(); els.sideBody.textContent = '';
    cmpChanges = []; cmpIdx = -1; cmpSel = null; cmpEditing = false; cmpStale = true;
    txt = null; txtSel = null; cmpParseErr = ''; cmpOfferText = false;
    els.cmpSrc.value = ''; els.cmpSrc.placeholder = '…or paste B here';
    els.cmpFmt.value = 'auto';
    els.cmpTree.textContent = '';
    showCmpError('');
    if (view === 'compare') { renderCompare(); updatePathBar(); }
  }

  function computeCompare() {
    cmpStale = false;
    cmpRoot = null; cmpRendered = null; cmpMsg = ''; cmpChanges = []; cmpIdx = -1; cmpSel = null;
    sideBuilt = null; sideRows = []; sideIndex = new Map();
    txt = null; txtSel = null; txtGapsOpen = new Set(); cmpOfferText = false;
    if (!srcText.trim() || !cmpText.trim()) return;
    if (cmpBy === 'text') { computeText(); return; }
    if (!doc) {
      cmpMsg = `A can't be read as data${els.errorText.textContent ? ` (${els.errorText.textContent.split('\n')[0]})` : ''}.`;
      cmpOfferText = true;
      return;
    }
    if (!cmpDoc) {
      cmpMsg = `B can't be read as data${cmpParseErr ? ` (${cmpParseErr.split('\n')[0]})` : ''}.`;
      cmpOfferText = true;
      return;
    }
    if ((doc.format === 'xml') !== (cmpDoc.format === 'xml')) {
      cmpMsg = `A is ${FORMATS[doc.format]} and B is ${FORMATS[cmpDoc.format]}. As data, XML only compares with XML.`;
      cmpOfferText = true;
      return;
    }
    try { cmpRoot = window.ODVDiff.diff(doc.root, cmpDoc.root); } catch (e) { cmpMsg = 'Could not compare: ' + e.message; return; }
    // Open every container that has changes inside; unchanged parts start closed.
    const walk = (d) => { if (d.kind === 'mod') { d.open = true; d.c.forEach(walk); } else if (d.kind !== 'eq') cmpChanges.push(d); };
    walk(cmpRoot);
    cmpRoot.open = true;
  }

  const splitLines = (t) => {
    const L = t.replace(/^\uFEFF/, '').split(/\r?\n/);
    if (L.length > 1 && L[L.length - 1] === '') L.pop();
    return L;
  };

  function computeText() {
    const A = splitLines(srcText), B = splitLines(cmpText);
    const key = (l) => { const k = textWs ? l.replace(/\s+/g, ' ').trim() : l; return textCase ? k.toLowerCase() : k; };
    const ops = window.ODVDiff.diffLines(A.map(key), B.map(key));
    const t = { A, B, ops, hunks: [], add: 0, del: 0, chg: 0 };
    ops.forEach((o, i) => {
      if (o.op === 'eq') return;
      t[o.op]++;
      if (i === 0 || ops[i - 1].op === 'eq') t.hunks.push(i);
    });
    txt = t;
    cmpChanges = t.hunks;
  }

  /* Hide values in text mode. Best effort without parsing: keys (before ':' or '='), tag and attribute
   * names, and punctuation stay; quoted strings, numbers, words after a key, XML text and comments
   * are replaced by their kind. */
  const KEY_PART = /^(\s*(?:-\s+)?(?:"(?:[^"\\]|\\.)*"|'[^']*'|[^\s:=#;,"'{}[\]<>][^:=#;"'{}[\]]*?)\s*(?::(?!\/\/)|=))/;
  function maskRest(t) {
    return t.replace(/("(?:[^"\\]|\\.)*"|'[^']*')|([^\s,{}[\]:;=]+)/g, (m, str, word) => {
      if (str) return MASK.str;
      if (/^(true|false|null|~)$/i.test(word)) return word;
      if (/^[-+]?(\d[\d_]*\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(word)) return MASK.num;
      return MASK.str;
    }).replace(/‹text›(\s+‹text›)+/g, MASK.str);
  }
  function maskLine(line) {
    const t = line.trim();
    if (!t) return line;
    if (/^(#|;|\/\/)/.test(t)) return line.slice(0, line.indexOf(t[0])) + t.match(/^(#|;|\/\/)/)[0] + ' ' + MASK.comment;
    if (t[0] === '<') {
      return line
        .replace(/<!--[\s\S]*?-->/g, `<!-- ${MASK.comment} -->`)
        .replace(/=\s*("[^"]*"|'[^']*')/g, `="${MASK.str}"`)
        .replace(/>([^<]*\S[^<]*)</g, `>${MASK.str}<`)
        .replace(/>([^<]*\S[^<]*)$/, `>${MASK.str}`);
    }
    const k = KEY_PART.exec(line);
    return k ? k[1] + maskRest(line.slice(k[1].length)) : maskRest(line);
  }

  // Children of a diff node. Unchanged / added / removed subtrees are expanded lazily from the model.
  function dKids(d) {
    if (d.c) return d.c;
    const n = d.kind === 'add' ? d.b : d.a;
    if (d.kind === 'chg' || !n.c || !n.c.length || singleText(n)) return (d.c = []);
    d.c = n.c.map((x, i) => ({
      kind: d.kind, a: d.kind === 'add' ? null : x, b: d.kind === 'add' ? x : (d.b && d.b.c ? d.b.c[i] || null : null),
      c: null, p: d, add: 0, del: 0, chg: 0,
    }));
    return d.c;
  }
  const singleText = (n) => n.t === 'el' && n.c.length === 1 && (n.c[0].t === 'text' || n.c[0].t === 'cdata') ? n.c[0] : null;
  const dVis = (d) => (onlyChanges && d.kind === 'mod' ? dKids(d).filter((x) => x.kind !== 'eq') : dKids(d));

  // Short one-line form of a model node: [css class, text].
  const MASK = { str: '‹text›', text: '‹text›', cdata: '‹text›', attr: '‹text›', num: '‹number›', bool: '‹true/false›', comment: '‹comment›' };
  const maskText = (v) => (cmpMask ? MASK.str : v);

  function brief(n) {
    if (cmpMask && MASK[n.t]) return ['mask', MASK[n.t]];
    switch (n.t) {
      case 'str': return ['s', JSON.stringify(n.v)];
      case 'num': return ['n', n.v];
      case 'bool': return ['b', n.v];
      case 'null': return ['z', 'null'];
      case 'attr': return ['s', JSON.stringify(n.v)];
      case 'text': return ['s', n.v];
      case 'cdata': return ['s', `<![CDATA[${n.v}]]>`];
      case 'comment': return ['z', `<!-- ${n.v} -->`];
      case 'pi': return ['z', `<?${n.k} ${n.v}?>`];
      case 'doctype': return ['z', `<!DOCTYPE ${n.v}>`];
      case 'doc': return ['summary', 'XML document'];
      case 'el': {
        const only = singleText(n);
        if (only) return ['t', `<${n.k}>${maskText(only.v)}</${n.k}>`];
        return ['t', n.c.length ? `<${n.k}> ${summary(n)}` : `<${n.k}/>`];
      }
      default: return ['summary', summary(n)];
    }
  }

  function dLabel(line, d) {
    const n = d.a || d.b;
    if (n.t === 'attr') { line.appendChild(span('a', '@' + n.k)); line.appendChild(span('p', ' = ')); return; }
    if (!n.p || doc.format === 'xml') return;
    if (n.p.t === 'arr') {
      const ia = d.a ? d.a.k : null, ib = d.b ? d.b.k : null;
      line.appendChild(span('p', ia != null && ib != null && ia !== ib ? `${ia}→${ib}` : String(ia != null ? ia : ib)));
    } else line.appendChild(span('k', JSON.stringify(n.k)));
    line.appendChild(span('p', ': '));
  }

  function dValue(line, d) {
    if (d.kind === 'chg') {
      const [, ta] = brief(d.a), [, tb] = brief(d.b);
      line.appendChild(span('old', ta));
      line.appendChild(span('p', ' → '));
      line.appendChild(span('new', tb));
      return;
    }
    const n = d.kind === 'add' ? d.b : d.a;
    if (n.t === 'el') {
      // Element head. For a changed element, only attributes equal in A and B stay inline (they say which
      // element this is); changed attributes are listed as child rows.
      line.appendChild(span('p', '<'));
      line.appendChild(span('t', n.k));
      const keep = d.kind === 'mod' ? n.a.filter(([an, av]) => d.b.a.some(([bn, bv]) => bn === an && bv === av)) : n.a;
      for (const [an, av] of keep) {
        line.appendChild(document.createTextNode(' '));
        line.appendChild(span('a', an)); line.appendChild(span('p', '="')); line.appendChild(span(cmpMask ? 'mask' : 's', maskText(av))); line.appendChild(span('p', '"'));
      }
      const only = d.kind !== 'mod' && singleText(n);
      if (!n.c.length) line.appendChild(span('p', ' />'));
      else if (only) { line.appendChild(span('p', '>')); line.appendChild(span(cmpMask ? 'mask' : 's', maskText(only.v))); line.appendChild(span('p', `</${n.k}>`)); }
      else { line.appendChild(span('p', '>')); if (d.kind !== 'mod') line.appendChild(span('summary', ' ' + summary(n))); }
      return;
    }
    if (d.kind === 'mod') { if (n.t === 'doc') line.appendChild(span('summary', 'XML document')); return; }
    const [cls, text] = brief(n);
    line.appendChild(span(cls, text));
  }

  function dCounts(line, d) {
    if (d.kind !== 'mod') return;
    const box = document.createElement('span');
    box.className = 'dcount';
    if (d.add) box.appendChild(span('c-add', `+${d.add}`));
    if (d.del) box.appendChild(span('c-del', `−${d.del}`));
    if (d.chg) box.appendChild(span('c-chg', `~${d.chg}`));
    const same = onlyChanges ? dKids(d).length - dVis(d).length : 0;
    if (same) box.appendChild(span('summary', `${same.toLocaleString()} unchanged`));
    line.appendChild(box);
  }

  function dLine(d) {
    const line = document.createElement('div');
    line.className = 'line dline d-' + d.kind;
    line.setAttribute('role', 'treeitem');
    line.title = KIND_LABEL[d.kind] || '';
    const cont = dVis(d).length > 0;
    if (cont) line.setAttribute('aria-expanded', d.open ? 'true' : 'false');
    line._d = d;
    line.appendChild(span('gut', GLYPH[d.kind]));
    const tog = span('tog' + (cont ? '' : ' leaf'), cont ? (d.open ? '▼' : '▶') : ' ');
    tog.dataset.tog = '1';
    line.appendChild(tog);
    dLabel(line, d);
    dValue(line, d);
    dCounts(line, d);
    if (d === cmpSel) line.classList.add('selected');
    return line;
  }

  function dRenderNode(d) {
    const wrap = document.createElement('div');
    wrap.className = 'node';
    d.el = dLine(d);
    wrap.appendChild(d.el);
    d.box = null; d.shown = 0;
    if (dVis(d).length) {
      d.box = document.createElement('div');
      d.box.setAttribute('role', 'group');
      wrap.appendChild(d.box);
      if (d.open) dRenderKids(d); else d.box.hidden = true;
    }
    return wrap;
  }

  function dRenderKids(d) {
    const kids = dVis(d);
    const target = Math.min(kids.length, Math.max(d.need || 0, d.shown + CHUNK));
    const old = d.box.lastChild;
    if (old && old.classList && old.classList.contains('more')) old.remove();
    const frag = document.createDocumentFragment();
    for (let i = d.shown; i < target; i++) frag.appendChild(dRenderNode(kids[i]));
    d.shown = target;
    if (d.shown < kids.length) {
      const more = document.createElement('div');
      more.className = 'more';
      more.textContent = `Show ${Math.min(CHUNK, kids.length - d.shown)} more (${(kids.length - d.shown).toLocaleString()} remaining)`;
      more._dmore = d;
      frag.appendChild(more);
    }
    d.box.appendChild(frag);
  }

  function dSetOpen(d, open) {
    if (!dVis(d).length || !!d.open === open) return;
    d.open = open;
    if (!d.el) return;
    if (open) { if (d.shown === 0) dRenderKids(d); d.box.hidden = false; } else d.box.hidden = true;
    const fresh = dLine(d);
    d.el.replaceWith(fresh);
    d.el = fresh;
  }

  function renderCmpTree() {
    els.cmpTree.textContent = '';
    cmpRendered = cmpRoot;
    if (cmpRoot) els.cmpTree.appendChild(dRenderNode(cmpRoot));
  }

  function dSelect(d) {
    if (cmpSel && cmpSel.el) cmpSel.el.classList.remove('selected');
    cmpSel = d;
    if (d && d.el) d.el.classList.add('selected');
    updatePathBar();
    if (cmpMode === 'side' && !els.cmpSide.hidden) renderSideWindow();
  }

  function updateCmpStats() {
    const box = els.cmpStats;
    box.textContent = '';
    const res = activeDiff();
    if (!res) return;
    const text = cmpBy === 'text';
    if (text ? !res.hunks.length : res.kind === 'eq') { box.appendChild(span('c-same', 'Identical')); box.title = ''; return; }
    const stat = (cls, sign, n, word) => {
      if (!n) return;
      const s = span(cls, sign + n.toLocaleString());
      s.appendChild(span('w', ' ' + word));
      box.appendChild(s);
    };
    stat('c-add', '+', res.add, 'added');
    stat('c-del', '−', res.del, 'removed');
    stat('c-chg', '~', res.chg, 'changed');
    box.title = `${res.add} ${text ? 'lines ' : ''}added, ${res.del} removed, ${res.chg} changed`;
    if (cmpIdx >= 0) box.appendChild(span('summary', `${cmpIdx + 1}/${cmpChanges.length.toLocaleString()}`));
  }

  function renderCompare() {
    if (cmpStale) computeCompare();
    const text = cmpBy === 'text';
    const hasB = !!cmpText.trim();
    const loading = !hasB || cmpEditing;
    els.cmpLoad.hidden = !loading;
    els.cmpCancel.hidden = !hasB;
    els.cmpInfo.hidden = !hasB || loading;
    const label = (name, d, t) => `${name || 'Untitled'} · ${text ? `${splitLinesCount(t).toLocaleString()} lines` : d ? FORMATS[d.format] : 'not readable'}`;
    els.cmpAName.textContent = srcText ? label(srcName, doc, srcText) : 'empty';
    els.cmpBName.textContent = hasB ? label(cmpName, cmpDoc, cmpText) : '';
    els.sideAName.textContent = els.cmpAName.textContent;
    els.sideBName.textContent = els.cmpBName.textContent;
    const res = activeDiff();
    let note = '';
    if (!srcText.trim()) note = loading ? 'A is empty: put the first file in the input pane too.' : 'A is empty. Load the first file in the input pane.';
    else if (!loading && !res && cmpMsg) note = cmpMsg;
    else if (!loading && res && text && !res.hunks.length) {
      note = 'No differences: the two texts are the same' + (textWs || textCase ? ` (ignoring ${[textWs && 'whitespace', textCase && 'case'].filter(Boolean).join(' and ')})` : '') + '.';
    } else if (!loading && res && !text && res.kind === 'eq') note = 'No differences: A and B hold the same data. Key order and number formatting (1 vs 1.0) are ignored. Switch to Text to compare the files line by line.';
    els.cmpNote.textContent = note;
    if (note && !res && cmpOfferText && !loading) {
      els.cmpNote.appendChild(document.createTextNode(' '));
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'linkbtn'; b.textContent = 'Compare as text instead';
      b.addEventListener('click', () => setCmpBy('text'));
      els.cmpNote.appendChild(b);
    }
    els.cmpNote.hidden = !note;
    const useSide = text || cmpMode === 'side';
    const show = !loading && !!res;
    els.cmpTree.hidden = !show || useSide;
    els.cmpSide.hidden = !show || !useSide;
    els.cmpLayoutSeg.hidden = text;
    els.cmpWs.hidden = !text;
    els.cmpCase.hidden = !text;
    [els.cmpPrev, els.cmpNext].forEach((b) => { b.disabled = !show || !cmpChanges.length; });
    [els.cmpOnly, els.cmpMask, els.cmpCopy, els.cmpModeSide, els.cmpModeTree].forEach((b) => { b.disabled = !show; });
    [els.cmpByData, els.cmpByText, els.cmpWs, els.cmpCase].forEach((b) => { b.disabled = loading; });
    els.cmpSwap.disabled = !doc && !srcText;
    if (show && !useSide && cmpRendered !== cmpRoot) renderCmpTree();
    if (show && useSide) { if (sideBuilt !== res) buildSide(); renderSideWindow(); }
    updateCmpStats();
    refreshTools();
    queueFit();
  }

  function splitLinesCount(t) {
    let n = 1;
    for (let i = 0; i < t.length; i++) if (t.charCodeAt(i) === 10) n++;
    return t.endsWith('\n') ? n - 1 : n;
  }

  function setCmpBy(m) {
    cmpBy = m;
    prefs.cmpBy = m; savePrefs();
    cmpStale = true;
    syncCmpTools();
    if (view === 'compare') renderCompare();
    updatePathBar();
  }

  function gotoChange(i) {
    if (!cmpChanges.length) return;
    cmpIdx = (i + cmpChanges.length) % cmpChanges.length;
    const d = cmpChanges[cmpIdx];
    if (cmpBy === 'text') { revealText(d); updateCmpStats(); return; }
    if (cmpMode === 'side') { revealSide(d); updateCmpStats(); return; }
    let redraw = false;
    for (let x = d.p; x; x = x.p) if (!x.open) { x.open = true; redraw = true; }
    for (let x = d; x.p; x = x.p) {
      const idx = dVis(x.p).indexOf(x);
      if (idx >= (x.p.need || 0)) x.p.need = idx + 1;
      if (!x.p.el || idx >= x.p.shown) redraw = true;
    }
    if (redraw) renderCmpTree();
    dSelect(d);
    updateCmpStats();
    if (d.el) d.el.scrollIntoView({ block: 'center' });
  }


  /* ---------- Side-by-side view ----------
   * The diff tree is flattened into aligned rows: each row has a left (A) and right (B) cell, and an
   * added or removed line leaves a blank cell on the other side, so both columns stay in step.
   * A and B live in one scroll container, so they always scroll together. Rows have a fixed height
   * and only the visible ones are in the DOM, so large files stay fast.
   */
  const RH = 22; // row height in px; must match .srow in style.css

  function sidePush(d, depth, part, k) {
    if (!sideIndex.has(d)) sideIndex.set(d, sideRows.length);
    sideRows.push({ d, depth, part, k });
  }
  const notAttr = (x) => (x.a || x.b).t !== 'attr';
  const changedAttrs = (d) => (d.kind === 'mod' && (d.a.t === 'el') ? d.c.filter((x) => !notAttr(x) && x.kind !== 'eq') : []);
  const leafLike = (n) => !n.c || !n.c.length || !!singleText(n);

  function sideKids(list, depth, gaps) {
    let run = [];
    // A single unchanged line is shown as is: a "⋯ 1 unchanged" row would take the same space.
    const flush = () => {
      if (run.length > 1) sideRows.push({ d: null, depth, part: 'gap', k: 'eq', gap: run.length });
      else if (run.length) sideEmit(run[0], depth);
      run = [];
    };
    for (const x of list) {
      if (gaps && sideOnly && x.kind === 'eq') { run.push(x); continue; }
      flush();
      sideEmit(x, depth);
    }
    flush();
  }

  function sideEmit(d, depth) {
    const n = d.kind === 'add' ? d.b : d.a;
    if (n.t === 'doc') { sideKids(d.kind === 'mod' ? d.c : dKids(d), depth, d.kind === 'mod'); return; }
    if (d.kind === 'chg') { sidePush(d, depth, 'line', 'chg'); return; }
    if (d.kind === 'mod') {
      // An element whose only content is text that changed reads best as one changed line.
      if (singleText(d.a) && singleText(d.b)) { sidePush(d, depth, 'line', 'chg'); return; }
      if (!d.open) { sidePush(d, depth, 'line', 'mod'); return; }
      sidePush(d, depth, 'open', changedAttrs(d).length ? 'chg' : 'mod');
      sideKids(d.c.filter(notAttr), depth + 1, true);
      sidePush(d, depth, 'close', 'mod');
      return;
    }
    if (leafLike(n) || !d.open) { sidePush(d, depth, 'line', d.kind); return; }
    sidePush(d, depth, 'open', d.kind);
    sideKids(dKids(d), depth + 1, false);
    sidePush(d, depth, 'close', d.kind);
  }

  const activeDiff = () => (cmpBy === 'text' ? txt : cmpRoot);

  function buildSide() {
    sideRows = []; sideIndex = new Map(); sideBuilt = activeDiff();
    if (cmpBy === 'text') { if (txt) buildTextRows(); return; }
    if (cmpRoot) sideEmit(cmpRoot, 0);
  }

  // Text rows: one per line pair. "Only changes" keeps 3 lines of context around each change and folds
  // the rest into "⋯ N unchanged lines" rows (click one to open it).
  function buildTextRows() {
    const ops = txt.ops, CTX = 3;
    txtRowOfOp = new Map();
    const push = (i) => { txtRowOfOp.set(i, sideRows.length); sideRows.push({ t: 1, i, k: ops[i].op }); };
    if (!sideOnly) { for (let i = 0; i < ops.length; i++) push(i); return; }
    const near = new Uint8Array(ops.length);
    for (let i = 0; i < ops.length; i++) {
      if (ops[i].op === 'eq') continue;
      for (let j = Math.max(0, i - CTX); j <= Math.min(ops.length - 1, i + CTX); j++) near[j] = 1;
    }
    let i = 0;
    while (i < ops.length) {
      if (near[i]) { push(i++); continue; }
      let j = i;
      while (j < ops.length && !near[j]) j++;
      if (j - i < 2 || txtGapsOpen.has(i)) for (let x = i; x < j; x++) push(x);
      else sideRows.push({ t: 1, part: 'gap', k: 'eq', gap: j - i, from: i, depth: 0 });
      i = j;
    }
  }

  function textCellEl(text, lineIdx, side, kind, ranges) {
    const el = document.createElement('div');
    const mark = side === 'L' ? (kind === 'del' ? '−' : kind === 'chg' ? '~' : '') : (kind === 'add' ? '+' : kind === 'chg' ? '~' : '');
    el.className = 'sc tx ' + side + (text == null ? ' fill' : '') + (mark ? ' x-' + kind : '');
    if (text == null) return el;
    const ln = document.createElement('span');
    ln.className = 'ln';
    ln.textContent = String(lineIdx + 1);
    el.appendChild(ln);
    const g = document.createElement('span');
    g.className = 'sg';
    g.textContent = mark;
    el.appendChild(g);
    const shown = cmpMask ? maskLine(text) : text;
    if (ranges && ranges.length && !cmpMask) {
      let at = 0;
      for (const [x, y] of ranges) {
        if (x > at) el.appendChild(document.createTextNode(shown.slice(at, x)));
        const h = document.createElement('span');
        h.className = 'hl';
        h.textContent = shown.slice(x, y);
        el.appendChild(h);
        at = y;
      }
      if (at < shown.length) el.appendChild(document.createTextNode(shown.slice(at)));
    } else el.appendChild(document.createTextNode(shown));
    if (shown.length > 60) el.title = shown.length > 2000 ? shown.slice(0, 2000) + '…' : shown;
    return el;
  }

  function textRowEl(i) {
    const row = sideRows[i];
    const el = document.createElement('div');
    el.className = 'srow k-' + row.k;
    el.style.top = (i * RH) + 'px';
    el._i = i;
    if (row.part === 'gap') {
      el.classList.add('gaprow');
      for (const side of ['L', 'R']) {
        const c = document.createElement('div');
        c.className = 'sc tx ' + side;
        c.appendChild(span('summary', `⋯ ${row.gap.toLocaleString()} unchanged line${row.gap === 1 ? '' : 's'}`));
        el.appendChild(c);
      }
      el.title = 'Show these lines';
      return el;
    }
    const o = txt.ops[row.i];
    if (row.i === txtSel) el.classList.add('sel');
    const ta = o.a != null ? txt.A[o.a] : null, tb = o.b != null ? txt.B[o.b] : null;
    if (o.op === 'chg' && !o.h) o.h = window.ODVDiff.diffChars(ta, tb);
    el.appendChild(textCellEl(ta, o.a, 'L', o.op, o.h && o.h.a));
    el.appendChild(textCellEl(tb, o.b, 'R', o.op, o.h && o.h.b));
    return el;
  }

  function revealText(opIdx) {
    if (sideBuilt !== txt) buildSide();
    let r = txtRowOfOp.get(opIdx);
    if (r === undefined) { sideOnly = false; syncCmpTools(); buildSide(); r = txtRowOfOp.get(opIdx) || 0; }
    const box = els.cmpSide;
    box.scrollTop = Math.max(0, els.sideBody.offsetTop + r * RH - box.clientHeight / 2 + RH);
    txtSel = opIdx;
    updatePathBar();
    renderSideWindow();
  }

  // One cell: [{cls, text}] parts plus the index of the part holding the value (for highlighting).
  function sideCell(n, row) {
    const parts = [];
    const put = (cls, text) => parts.push({ cls, text });
    let vi = -1;
    const d = row.d;
    if (row.part === 'close') {
      put('p', n.t === 'arr' ? ']' : n.t === 'obj' ? '}' : `</${n.k}>`);
      return { parts, vi };
    }
    if (n.p && n.p.t === 'obj') { put('k', JSON.stringify(n.k)); put('p', ': '); }
    if (n.t === 'el') {
      const hot = new Set(changedAttrs(d).map((x) => (x.a || x.b).k));
      put('p', '<'); put('t', n.k);
      for (const [an, av] of n.a) {
        put('p', ' '); put('a' + (hot.has(an) ? ' hl' : ''), an); put('p', '="');
        put(cmpMask ? 'mask' : 's' + (hot.has(an) ? ' hl' : ''), maskText(av)); put('p', '"');
      }
      const only = singleText(n);
      if (row.part === 'open') put('p', '>');
      else if (!n.c.length) put('p', ' />');
      else if (only) { put('p', '>'); vi = parts.length; put(cmpMask ? 'mask' : 's', maskText(only.v)); put('p', `</${n.k}>`); }
      else { put('p', '>'); put('summary', ` ${summary(n)} `); put('p', `</${n.k}>`); }
    } else if (n.t === 'obj' || n.t === 'arr') {
      const [o, c] = n.t === 'arr' ? ['[', ']'] : ['{', '}'];
      if (row.part === 'open') put('p', o);
      else if (!n.c.length) put('p', o + c);
      else { put('p', o + '…' + c); put('summary', ' ' + summary(n)); }
    } else {
      const [cls, text] = brief(n);
      vi = parts.length; put(cls, text);
    }
    if (row.part === 'line' && d.kind === 'mod' && row.k === 'mod') {
      if (d.add) put('c-add', `  +${d.add}`);
      if (d.del) put('c-del', `  −${d.del}`);
      if (d.chg) put('c-chg', `  ~${d.chg}`);
    }
    return { parts, vi };
  }

  // Mark the part of two values that differs (common start and end are left plain).
  function markDiff(L, R) {
    if (cmpMask || L.vi < 0 || R.vi < 0) return;
    const a = L.parts[L.vi].text, b = R.parts[R.vi].text;
    // Numbers, booleans, null: highlight the whole value. Text: only the part that differs.
    if (!/(^| )s( |$)/.test(L.parts[L.vi].cls) || !/(^| )s( |$)/.test(R.parts[R.vi].cls)) {
      L.parts[L.vi].cls += ' hl'; R.parts[R.vi].cls += ' hl';
      return;
    }
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    let j = 0;
    while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
    const split = (cell, t) => {
      const p = cell.parts[cell.vi];
      const mid = t.slice(i, t.length - j);
      if (!mid) return;
      cell.parts.splice(cell.vi, 1,
        { cls: p.cls, text: t.slice(0, i) }, { cls: p.cls + ' hl', text: mid }, { cls: p.cls, text: t.slice(t.length - j) });
    };
    split(L, a); split(R, b);
  }

  function sideCellEl(cell, side, row) {
    const el = document.createElement('div');
    const kind = row.k;
    const mark = side === 'L' ? (kind === 'del' ? '−' : kind === 'chg' ? '~' : '') : (kind === 'add' ? '+' : kind === 'chg' ? '~' : '');
    el.className = 'sc ' + side + (cell ? '' : ' fill') + (mark ? ' x-' + kind : '');
    if (!cell) return el;
    el.style.paddingLeft = (22 + row.depth * 16) + 'px';
    const g = document.createElement('span');
    g.className = 'sg';
    g.textContent = mark;
    el.appendChild(g);
    const n = cell.node;
    const foldable = row.part === 'open' || (row.part === 'line' && row.d.kind !== 'chg' && !leafLike(n));
    if (foldable) {
      const t = document.createElement('span');
      t.className = 'tog';
      t.dataset.tog = '1';
      t.textContent = row.part === 'open' ? '▼' : '▶';
      el.appendChild(t);
    }
    let full = '';
    for (const p of cell.parts) {
      if (!p.text) continue;
      const s = document.createElement('span');
      s.className = p.cls;
      s.textContent = p.text;
      el.appendChild(s);
      full += p.text;
    }
    if (full.length > 40) el.title = full.length > 2000 ? full.slice(0, 2000) + '…' : full;
    return el;
  }

  function sideRowEl(i) {
    const row = sideRows[i];
    const el = document.createElement('div');
    el.className = 'srow k-' + row.k;
    el.style.top = (i * RH) + 'px';
    el._i = i;
    if (row.part === 'gap') {
      el.classList.add('gaprow');
      for (const side of ['L', 'R']) {
        const c = document.createElement('div');
        c.className = 'sc ' + side;
        c.style.paddingLeft = (22 + row.depth * 16) + 'px';
        c.appendChild(span('summary', `⋯ ${row.gap.toLocaleString()} unchanged`));
        el.appendChild(c);
      }
      el.title = 'Show unchanged lines';
      return el;
    }
    const d = row.d;
    if (d === cmpSel && row.part !== 'close') el.classList.add('sel');
    const nL = d.kind === 'add' ? null : d.a;
    const nR = d.kind === 'del' ? null : (d.kind === 'eq' ? d.b || d.a : d.b);
    const L = nL ? sideCell(nL, row) : null;
    const R = nR ? sideCell(nR, row) : null;
    if (L) L.node = nL;
    if (R) R.node = nR;
    if (L && R && row.k === 'chg' && row.part === 'line') markDiff(L, R);
    el.appendChild(sideCellEl(L, 'L', row));
    el.appendChild(sideCellEl(R, 'R', row));
    return el;
  }

  let sideFrame = 0;
  function renderSideWindow() {
    sideFrame = 0;
    const box = els.cmpSide, body = els.sideBody;
    body.style.height = (sideRows.length * RH) + 'px';
    const top = box.scrollTop - body.offsetTop;
    const start = Math.max(0, Math.floor(top / RH) - 15);
    const end = Math.min(sideRows.length, start + Math.ceil(box.clientHeight / RH) + 30);
    const frag = document.createDocumentFragment();
    for (let i = start; i < end; i++) frag.appendChild(sideRows[i].t ? textRowEl(i) : sideRowEl(i));
    body.textContent = '';
    body.appendChild(frag);
  }
  const queueSide = () => { if (!sideFrame) sideFrame = requestAnimationFrame(renderSideWindow); };

  function rebuildSide() {
    const keep = els.cmpSide.scrollTop;
    buildSide();
    els.cmpSide.scrollTop = keep;
    renderSideWindow();
  }

  function revealSide(d) {
    let changed = false;
    for (let x = d.p; x; x = x.p) if (!x.open) { x.open = true; changed = true; }
    if (changed || sideBuilt !== activeDiff()) buildSide();
    let x = d;
    while (x && !sideIndex.has(x)) x = x.p; // attributes and element text sit on their element's line
    const i = x ? sideIndex.get(x) : 0;
    const box = els.cmpSide;
    box.scrollTop = Math.max(0, els.sideBody.offsetTop + i * RH - box.clientHeight / 2 + RH);
    cmpSel = d;
    updatePathBar();
    renderSideWindow();
  }

  function setCmpMode(m) {
    cmpMode = m;
    prefs.cmpMode = m; savePrefs();
    syncCmpTools();
    cmpRendered = null;
    if (view === 'compare') renderCompare();
    if (cmpSel && m === 'side' && !els.cmpSide.hidden) revealSide(cmpSel);
  }

  function syncCmpTools() {
    const side = cmpMode === 'side';
    els.cmpModeSide.setAttribute('aria-pressed', side ? 'true' : 'false');
    els.cmpModeTree.setAttribute('aria-pressed', side ? 'false' : 'true');
    els.cmpOnly.setAttribute('aria-pressed', (side || cmpBy === 'text' ? sideOnly : onlyChanges) ? 'true' : 'false');
    els.cmpByData.setAttribute('aria-pressed', cmpBy === 'data' ? 'true' : 'false');
    els.cmpByText.setAttribute('aria-pressed', cmpBy === 'text' ? 'true' : 'false');
    els.cmpWs.setAttribute('aria-pressed', textWs ? 'true' : 'false');
    els.cmpCase.setAttribute('aria-pressed', textCase ? 'true' : 'false');
    els.cmpMask.setAttribute('aria-pressed', cmpMask ? 'true' : 'false');
    els.cmpCopy.title = cmpMask
      ? 'Copy the list of changes for an AI assistant. Values are hidden: only paths, types and what changed.'
      : 'Copy the list of changes, with paths and values, for an AI assistant. Turn on Hide values to leave the values out.';
    els.cmpCopyLabel.textContent = 'Copy for AI';
    els.cmpCopy.classList.toggle('masked', cmpMask);
    queueFit();
  }

  /* ---------- Copy for AI ---------- */
  function compact(n, max) {
    let out = '', cut = false;
    const put = (t) => {
      if (cut) return;
      if (out.length + t.length > max) { out += t.slice(0, Math.max(0, max - out.length)); cut = true; } else out += t;
    };
    const walk = (x) => {
      if (cut) return;
      switch (x.t) {
        case 'obj':
          put('{');
          for (let i = 0; i < x.c.length && !cut; i++) { if (i) put(', '); put(JSON.stringify(String(x.c[i].k)) + ': '); walk(x.c[i]); }
          put('}'); break;
        case 'arr':
          put('[');
          for (let i = 0; i < x.c.length && !cut; i++) { if (i) put(', '); walk(x.c[i]); }
          put(']'); break;
        case 'el':
          put('<' + x.k + x.a.map(([k, v]) => ` ${k}="${maskText(v)}"`).join('') + (x.c.length ? '>' : '/>'));
          if (x.c.length) { for (let i = 0; i < x.c.length && !cut; i++) walk(x.c[i]); put(`</${x.k}>`); }
          break;
        case 'doc':
          for (let i = 0; i < x.c.length && !cut; i++) walk(x.c[i]);
          break;
        default: put(brief(x)[1]);
      }
    };
    walk(n);
    return cut ? out + '…' : out;
  }

  function aiReport() {
    const xml = doc.format === 'xml';
    const MAX = 1000;
    const lines = [];
    const fmtList = doc.format === cmpDoc.format ? FORMATS[doc.format] : `${FORMATS[doc.format]} and ${FORMATS[cmpDoc.format]}`;
    lines.push(`Differences between two ${fmtList} documents.`);
    lines.push(`A (before): ${srcName || 'Untitled'} (${FORMATS[doc.format]})`);
    lines.push(`B (after): ${cmpName || 'Untitled'} (${FORMATS[cmpDoc.format]})`);
    lines.push(`Summary: ${cmpRoot.add} added, ${cmpRoot.del} removed, ${cmpRoot.chg} changed.`);
    lines.push(`Compared as data, not text: key order${xml ? '' : ', whitespace and number formatting'} are ignored.`);
    lines.push(`Paths are ${xml ? 'XPath' : 'JSONPath'}; removed and changed items use A's positions, added items use B's.`);
    if (cmpMask) lines.push('Values are hidden on purpose; each value is replaced by its type, e.g. ‹text› or ‹number›.');
    lines.push('Legend: "+" only in B, "-" only in A, "~" changed (A → B).');
    lines.push('');
    for (const d of cmpChanges.slice(0, MAX)) {
      const pa = d.a ? pathOf(d.a, doc.format) : null;
      const pb = d.b ? pathOf(d.b, cmpDoc.format) : null;
      if (d.kind === 'add') lines.push(`+ ${pb}: ${compact(d.b, 240)}`);
      else if (d.kind === 'del') lines.push(`- ${pa}: ${compact(d.a, 240)}`);
      else lines.push(`~ ${pa}: ${compact(d.a, 160)} → ${compact(d.b, 160)}${pb && pb !== pa ? `   (in B: ${pb})` : ''}`);
    }
    if (cmpChanges.length > MAX) lines.push(`… and ${(cmpChanges.length - MAX).toLocaleString()} more changes not listed.`);
    return lines.join('\n') + '\n';
  }

  function copyText(t) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(t);
    return new Promise((ok, fail) => {
      const ta = document.createElement('textarea');
      ta.value = t; ta.setAttribute('readonly', ''); ta.className = 'offscreen';
      document.body.appendChild(ta); ta.select();
      const done = document.execCommand('copy');
      ta.remove();
      if (done) ok(); else fail(new Error('copy failed'));
    });
  }

  function aiTextReport() {
    const t = txt, MAX_LINES = 3000;
    const show = (l) => (cmpMask ? maskLine(l) : l);
    const out = [];
    out.push('Line-by-line differences between two text files.');
    out.push(`A (before): ${srcName || 'Untitled'}, ${t.A.length} lines`);
    out.push(`B (after): ${cmpName || 'Untitled'}, ${t.B.length} lines`);
    out.push(`Summary: ${t.add} lines added, ${t.del} removed, ${t.chg} changed, in ${t.hunks.length} place${t.hunks.length === 1 ? '' : 's'}.`);
    if (textWs || textCase) out.push(`Ignored: ${[textWs && 'whitespace', textCase && 'upper/lower case'].filter(Boolean).join(' and ')}.`);
    if (cmpMask) out.push('Values are hidden on purpose; they are replaced by their kind, e.g. ‹text› or ‹number›.');
    out.push('Each block starts with "@@ A line X, B line Y". "-" lines are only in A, "+" lines only in B, "  " lines are unchanged context.');
    out.push('');
    let used = 0, h = 0;
    for (; h < t.hunks.length && used < MAX_LINES; h++) {
      let i = t.hunks[h], end = i;
      while (end < t.ops.length && t.ops[end].op !== 'eq') end++;
      const first = t.ops[i];
      const before = i > 0 ? t.ops[i - 1] : null;
      const aLine = first.a != null ? first.a + 1 : (before ? before.a + 2 : 1);
      const bLine = first.b != null ? first.b + 1 : (before ? before.b + 2 : 1);
      out.push(`@@ A line ${aLine}, B line ${bLine}`);
      if (before) out.push('  ' + show(t.A[before.a]));
      const minus = [], plus = [];
      for (let x = i; x < end; x++) {
        const o = t.ops[x];
        if (o.a != null) minus.push('- ' + show(t.A[o.a]));
        if (o.b != null) plus.push('+ ' + show(t.B[o.b]));
      }
      out.push(...minus, ...plus);
      if (end < t.ops.length) out.push('  ' + show(t.A[t.ops[end].a]));
      out.push('');
      used += minus.length + plus.length + 3;
    }
    if (h < t.hunks.length) out.push(`… and ${(t.hunks.length - h).toLocaleString()} more changed places not listed.`);
    return out.join('\n');
  }

  function copyForAI() {
    if (cmpBy === 'text' ? !txt : (!cmpRoot || !doc || !cmpDoc)) return;
    const n = cmpBy === 'text' ? txt.add + txt.del + txt.chg : cmpChanges.length;
    copyText(cmpBy === 'text' ? aiTextReport() : aiReport()).then(() => {
      const what = cmpBy === 'text' ? 'changed line' : 'change';
      els.cmpCopyLabel.textContent = n ? `Copied ${n.toLocaleString()} ${what}${n === 1 ? '' : 's'}${cmpMask ? ' (values hidden)' : ''}` : 'Copied: no changes';
      els.cmpCopy.classList.add('copied');
      queueFit();
      setTimeout(() => { els.cmpCopy.classList.remove('copied'); syncCmpTools(); }, 1600);
    }, () => { els.cmpCopyLabel.textContent = 'Copy failed'; setTimeout(syncCmpTools, 1600); });
  }

  function swapAB() {
    if (!cmpText && !srcText) return;
    const bText = cmpText, bName = cmpName;
    const aText = srcText, aName = srcName;
    const bFmt = els.cmpFmt.value;
    els.cmpFmt.value = els.fmt.value;
    els.cmpSrc.value = aText.length <= BIG_TEXT ? aText : '';
    setB(aText, aName);
    cmpEditing = !aText.trim();
    els.fmt.value = bFmt;
    if (bText) setSource(bText, bName); else clearA();
    if (view === 'compare') renderCompare();
  }

  function clearA() {
    srcText = ''; srcName = ''; editorDetached = false;
    els.src.value = ''; els.bigFile.hidden = true;
    updateSrcInfo(); reparse();
  }

  /* ====================== Samples (built in, nothing fetched) ====================== */
  const SAMPLES = {
    json: ['sample.json', JSON.stringify({
      id: 'cus_8f3a', name: 'Ada Example', email: 'ada@example.com', active: true, balance: 1280.5, manager: null,
      tags: ['beta', 'priority'],
      address: { street: '1 Sample Way', city: 'Springfield', postcode: '00000', geo: { lat: 39.78, lng: -89.65 } },
      orders: [
        { orderId: 'A-1001', total: 42.5, status: 'shipped', items: [{ sku: 'KB-01', qty: 1, price: 30 }, { sku: 'MS-02', qty: 1, price: 12.5 }] },
        { orderId: 'A-1002', total: 18, status: 'pending', items: [{ sku: 'CB-07', qty: 2, price: 9 }] },
        { orderId: 'A-1003', total: 99.99, status: 'refunded', items: [] },
      ],
    }, null, 2)],
    jsonl: ['events.jsonl', '{"ts":"2026-11-30T09:00:01Z","level":"info","msg":"server started","port":8080}\n{"ts":"2026-11-30T09:00:04Z","level":"warn","msg":"slow query","ms":1840}\n{"ts":"2026-11-30T09:01:12Z","level":"error","msg":"payment failed","code":"card_declined"}\n'],
    xml: ['catalog.xml', '<?xml version="1.0" encoding="UTF-8"?>\n<!-- Sample product catalog -->\n<catalog xmlns:ex="http://example.com/ns" updated="2026-11-30">\n  <book id="bk101" lang="en">\n    <title>Practical XML</title>\n    <author>Jane Doe</author>\n    <price currency="USD">44.95</price>\n    <ex:note><![CDATA[Contains <markup> & symbols]]></ex:note>\n  </book>\n  <book id="bk102">\n    <title>Data on the Wire</title>\n    <author>John Roe</author>\n    <price currency="EUR">39.00</price>\n  </book>\n  <book id="bk103">\n    <title>Offline First</title>\n    <author>Mia Sample</author>\n    <price currency="USD">29.50</price>\n  </book>\n</catalog>\n'],
    yaml: ['deployment.yaml', '# Sample Kubernetes-style config\napiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: web\n  labels: {app: web, tier: frontend}\nspec:\n  replicas: 3\n  template:\n    spec:\n      containers:\n        - name: nginx\n          image: "nginx:1.27"\n          ports:\n            - containerPort: 80\n          env:\n            - name: LOG_LEVEL\n              value: info\n            - name: FEATURE_FLAGS\n              value: "search,export"\n          resources: &limits\n            cpu: 500m\n            memory: 256Mi\n        - name: sidecar\n          image: busybox\n          resources: *limits\nnotes: |\n  Multi-line text\n  is kept as written.\n'],
    csv: ['customers.csv', 'id,name,email,country,signup_date,plan,mrr\n1,Ada Example,ada@example.com,US,2026-01-14,pro,49\n2,Bo Sample,bo@example.com,DE,2026-02-02,free,0\n3,"Chen, Li",chen@example.com,SG,2026-03-21,team,199\n4,Dana Roe,dana@example.com,BR,2026-05-09,pro,49\n5,Eli Test,eli@example.com,CA,2026-07-30,team,199\n'],
    tsv: ['metrics.tsv', 'date\tvisits\tsignups\tconversion\n2026-11-24\t1204\t31\t2.57%\n2026-11-25\t1388\t40\t2.88%\n2026-11-26\t1192\t27\t2.27%\n'],
    toml: ['config.toml', '# Sample app config\ntitle = "Example service"\n\n[server]\nhost = "0.0.0.0"\nport = 8080\ntimeout = "30s"\n\n[database]\nurl = "postgres://localhost/app"\npool = { min = 2, max = 10 }\nreplicas = ["db-2", "db-3"]\n\n[[workers]]\nname = "mailer"\nconcurrency = 4\n\n[[workers]]\nname = "thumbnails"\nconcurrency = 8\n'],
    ini: ['settings.ini', '; Sample INI file\napp_name = Example\n\n[server]\nhost = example.internal\nport = 8443\n\n[logging]\nlevel = debug\nfile = /var/log/app.log\n'],
    env: ['.env', '# Sample environment file (fake values)\nNODE_ENV=production\nAPI_URL=https://api.example.com\nAPI_KEY="sk_test_not_a_real_key"\nDATABASE_URL=postgres://user:pass@localhost:5432/app\nFEATURE_SEARCH=true\n'],
  };

  function loadSample() {
    const f = els.fmt.value === 'auto' ? 'json' : els.fmt.value;
    const [name, text] = SAMPLES[f];
    setSource(text, name);
  }

  /* ====================== Save ====================== */
  function save() {
    if (!doc) return;
    const isXML = doc.format === 'xml';
    const blob = new Blob([pretty() + '\n'], { type: isXML ? 'application/xml' : 'application/json' });
    const base = (srcName && srcName !== 'pasted text' ? srcName.replace(/^\./, '').replace(/\.[^.]+$/, '') : 'data') || 'data';
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = base + (isXML ? '.xml' : '.json');
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  /* ====================== Layout: split panes ====================== */
  const MOBILE = window.matchMedia('(max-width: 760px)');
  let prefs = { layout: null, split: { row: 40, col: 42 }, hideInput: false };
  try { const s = JSON.parse(localStorage.getItem('odv-ui') || 'null'); if (s) prefs = { ...prefs, ...s, split: { ...prefs.split, ...(s.split || {}) } }; } catch (_) { /* storage unavailable */ }
  const savePrefs = () => { try { localStorage.setItem('odv-ui', JSON.stringify(prefs)); } catch (_) { /* ignore */ } };

  function currentLayout() {
    if (MOBILE.matches) return 'col';
    return prefs.layout || 'row';
  }

  function applyLayout() {
    const lay = currentLayout();
    els.workspace.dataset.layout = lay;
    els.workspace.style.setProperty('--split', prefs.split[lay] + '%');
    els.workspace.classList.toggle('input-hidden', !!prefs.hideInput);
    els.splitter.setAttribute('aria-orientation', lay === 'row' ? 'vertical' : 'horizontal');
    els.splitter.setAttribute('aria-valuenow', String(Math.round(prefs.split[lay])));
    const next = lay === 'row' ? 'stacked' : 'side-by-side';
    els.layoutBtn.title = MOBILE.matches ? 'Stacked layout on small screens' : `Switch to ${next} layout`;
    els.layoutBtn.disabled = MOBILE.matches;
    els.layoutBtn.querySelector('use').setAttribute('href', lay === 'row' ? '#i-rows' : '#i-cols');
    els.toggleInputBtn.setAttribute('aria-pressed', prefs.hideInput ? 'true' : 'false');
    els.toggleInputBtn.title = prefs.hideInput ? 'Show input pane' : 'Hide input pane';
    els.toggleInputBtn.setAttribute('aria-label', els.toggleInputBtn.title);
  }

  function setSplit(pct) {
    const lay = currentLayout();
    prefs.split[lay] = Math.max(15, Math.min(85, pct));
    els.workspace.style.setProperty('--split', prefs.split[lay] + '%');
    els.splitter.setAttribute('aria-valuenow', String(Math.round(prefs.split[lay])));
  }

  els.splitter.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    els.splitter.setPointerCapture(e.pointerId);
    els.splitter.classList.add('dragging');
    document.body.classList.add('resizing');
    document.body.dataset.dir = currentLayout();
    const rect = els.workspace.getBoundingClientRect();
    const cs = getComputedStyle(els.workspace);
    const padL = parseFloat(cs.paddingLeft), padR = parseFloat(cs.paddingRight), padT = parseFloat(cs.paddingTop), padB = parseFloat(cs.paddingBottom);
    const move = (ev) => {
      if (currentLayout() === 'row') setSplit(((ev.clientX - rect.left - padL) / (rect.width - padL - padR)) * 100);
      else setSplit(((ev.clientY - rect.top - padT) / (rect.height - padT - padB)) * 100);
    };
    const up = () => {
      els.splitter.classList.remove('dragging');
      document.body.classList.remove('resizing');
      els.splitter.removeEventListener('pointermove', move);
      els.splitter.removeEventListener('pointerup', up);
      els.splitter.removeEventListener('pointercancel', up);
      savePrefs();
    };
    els.splitter.addEventListener('pointermove', move);
    els.splitter.addEventListener('pointerup', up);
    els.splitter.addEventListener('pointercancel', up);
  });
  els.splitter.addEventListener('dblclick', () => { setSplit(currentLayout() === 'row' ? 40 : 42); savePrefs(); });
  els.splitter.addEventListener('keydown', (e) => {
    const lay = currentLayout();
    const dec = lay === 'row' ? 'ArrowLeft' : 'ArrowUp';
    const inc = lay === 'row' ? 'ArrowRight' : 'ArrowDown';
    const step = e.shiftKey ? 10 : 2;
    if (e.key === dec) setSplit(prefs.split[lay] - step);
    else if (e.key === inc) setSplit(prefs.split[lay] + step);
    else if (e.key === 'Home') setSplit(15);
    else if (e.key === 'End') setSplit(85);
    else return;
    e.preventDefault();
    savePrefs();
  });

  els.layoutBtn.addEventListener('click', () => {
    prefs.layout = currentLayout() === 'row' ? 'col' : 'row';
    savePrefs(); applyLayout();
  });
  els.toggleInputBtn.addEventListener('click', () => {
    prefs.hideInput = !prefs.hideInput;
    savePrefs(); applyLayout();
  });
  MOBILE.addEventListener('change', applyLayout);

  /* ====================== Events ====================== */
  els.file.addEventListener('change', () => { readFile(els.file.files[0]); els.file.value = ''; });

  let dragDepth = 0;
  const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
  // In the Compare view, a file dropped on the compare panel becomes B; anywhere else it becomes A.
  const overB = (e) => view === 'compare' && e.target instanceof Node && els.compare.contains(e.target);
  const showDropTarget = (e) => {
    const b = overB(e);
    els.cmpDrop.hidden = !b;
    els.dropOverlay.hidden = b;
    if (!b && prefs.hideInput) { prefs.hideInput = false; applyLayout(); }
  };
  const hideDropTargets = () => { els.dropOverlay.hidden = true; els.cmpDrop.hidden = true; };
  document.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    showDropTarget(e);
  });
  document.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    showDropTarget(e);
  });
  document.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) hideDropTargets();
  });
  document.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    hideDropTargets();
    const f = e.dataTransfer.files[0];
    if (f) readFile(f, overB(e));
  });

  let editTimer;
  let replacingAll = false;
  els.src.addEventListener('beforeinput', () => {
    const { selectionStart: s, selectionEnd: e, value } = els.src;
    replacingAll = !value || (s === 0 && e === value.length);
  });
  els.src.addEventListener('input', () => {
    srcText = els.src.value;
    if (!srcName || replacingAll) srcName = 'pasted text';
    replacingAll = false;
    if (!srcText) srcName = '';
    updateSrcInfo();
    clearTimeout(editTimer);
    editTimer = setTimeout(() => reparse({ keepOpen: true }), srcText.length > LIVE_LIMIT ? 900 : 250);
  });
  els.src.addEventListener('keydown', (e) => {
    // Tab inserts two spaces instead of leaving the editor; Esc then Tab moves focus as usual.
    if (e.key === 'Tab' && !e.shiftKey && !els.src._escaped) {
      e.preventDefault();
      const { selectionStart: s, selectionEnd: en } = els.src;
      els.src.setRangeText('  ', s, en, 'end');
      els.src.dispatchEvent(new Event('input'));
    }
    els.src._escaped = e.key === 'Escape';
  });
  els.editBig.addEventListener('click', () => {
    editorDetached = false;
    els.src.value = srcText;
    els.bigFile.hidden = true;
    updateSrcInfo();
  });

  els.fmt.addEventListener('change', () => { if (srcText) reparse(); });
  els.sampleBtn.addEventListener('click', loadSample);
  els.sampleLink.addEventListener('click', loadSample);
  els.clearBtn.addEventListener('click', clearAll);
  els.saveBtn.addEventListener('click', save);

  els.tree.addEventListener('click', (e) => {
    const more = e.target.closest('.more');
    if (more) { renderChildren(more._more); return; }
    const line = e.target.closest('.line');
    if (!line) return;
    const n = line._node;
    if (e.target.closest('[data-tog]') || e.detail === 2) setOpen(n, !n.open);
    select(n);
  });
  els.tree.addEventListener('mousedown', (e) => { if (e.detail > 1) e.preventDefault(); });

  els.tree.addEventListener('keydown', (e) => {
    if (!doc) return;
    if (!selected) { if (/^Arrow/.test(e.key)) { select(doc.root); e.preventDefault(); } return; }
    const lines = Array.from(els.tree.querySelectorAll('.line')).filter((l) => l.offsetParent);
    const i = lines.indexOf(selected.el);
    let target = null;
    if (e.key === 'ArrowDown') target = lines[i + 1];
    else if (e.key === 'ArrowUp') target = lines[i - 1];
    else if (e.key === 'ArrowRight') { if (isContainer(selected) && !selected.open) setOpen(selected, true); else target = lines[i + 1]; }
    else if (e.key === 'ArrowLeft') { if (selected.open) setOpen(selected, false); else if (selected.p && selected.p.el) target = selected.p.el; }
    else if (e.key === 'Enter' || e.key === ' ') setOpen(selected, !selected.open);
    else if (e.key === 'Home') target = lines[0];
    else if (e.key === 'End') target = lines[lines.length - 1];
    else return;
    e.preventDefault();
    if (target) { select(target._node); target.scrollIntoView({ block: 'nearest' }); }
  });

  els.table.addEventListener('click', (e) => {
    if (e.target.closest('.more')) { renderTable(true); return; }
    const td = e.target.closest('td.cell');
    if (!td) return;
    els.table.querySelectorAll('td.sel').forEach((x) => x.classList.remove('sel'));
    td.classList.add('sel');
    const n = td._node;
    reveal(n);
    select(n, { fromTable: true });
  });
  els.table.addEventListener('dblclick', (e) => {
    const td = e.target.closest('td.cell');
    if (!td) return;
    setView('tree');
    reveal(td._node); select(td._node);
    if (td._node.el) td._node.el.scrollIntoView({ block: 'center' });
  });

  els.pathBar.addEventListener('click', () => {
    const t = els.pathBar._path;
    if (!t) return;
    copyText(t).then(() => {
      els.pathBar.classList.add('copied');
      els.pathText.textContent = 'Copied ' + t;
      setTimeout(() => { els.pathBar.classList.remove('copied'); updatePathBar(); }, 1200);
    }, () => {});
  });

  let searchTimer;
  els.search.addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 200); });
  els.search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(searchTimer);
      if (els.search.value.trim().toLowerCase() !== query) { runSearch(); return; }
      gotoHit(hitIdx + (e.shiftKey ? -1 : 1));
    } else if (e.key === 'Escape') {
      els.search.value = ''; runSearch(); els.tree.focus();
    }
  });
  els.nextHit.addEventListener('click', () => gotoHit(hitIdx + 1));
  els.prevHit.addEventListener('click', () => gotoHit(hitIdx - 1));

  els.expandAll.addEventListener('click', () => {
    if (view === 'compare') {
      if (!cmpRoot) return;
      let budget = EXPAND_BUDGET;
      const queue = [cmpRoot];
      while (queue.length && budget > 0) {
        const d = queue.shift();
        const kids = dVis(d);
        if (!kids.length) continue;
        d.open = true;
        budget -= kids.length;
        for (const k of kids) queue.push(k);
      }
      renderCmpTree();
      return;
    }
    if (!doc) return;
    let budget = EXPAND_BUDGET;
    const queue = [doc.root];
    while (queue.length && budget > 0) {
      const n = queue.shift();
      if (!isContainer(n)) continue;
      n.open = true;
      budget -= n.c.length;
      for (const c of n.c) queue.push(c);
    }
    setView('tree'); renderTree();
  });
  els.collapseAll.addEventListener('click', () => {
    if (view === 'compare') {
      if (!cmpRoot) return;
      const stack = [cmpRoot];
      while (stack.length) { const d = stack.pop(); d.open = false; if (d.c) stack.push(...d.c); }
      cmpRoot.open = true;
      renderCmpTree();
      return;
    }
    if (!doc) return;
    const stack = [doc.root];
    while (stack.length) { const n = stack.pop(); n.open = false; if (n.c) stack.push(...n.c); }
    doc.root.open = true;
    setView('tree'); renderTree();
  });

  document.querySelectorAll('.tab').forEach((tab) => tab.addEventListener('click', () => setView(tab.dataset.view)));

  // Compare
  els.cmpFile.accept = els.file.accept;
  for (const o of els.fmt.options) els.cmpFmt.add(new Option(o.text, o.value));
  els.cmpFile.addEventListener('change', () => { readFile(els.cmpFile.files[0], true); els.cmpFile.value = ''; });
  els.cmpGo.addEventListener('click', compareFromText);
  els.cmpSrc.addEventListener('paste', () => setTimeout(compareFromText, 0));
  els.cmpSrc.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); compareFromText(); }
  });
  els.cmpFmt.addEventListener('change', () => { if (cmpText) { setB(cmpText, cmpName); renderCompare(); } });
  els.cmpCancel.addEventListener('click', () => { cmpEditing = false; showCmpError(''); renderCompare(); });
  els.cmpEdit.addEventListener('click', () => {
    cmpEditing = true;
    if (cmpText.length <= BIG_TEXT) els.cmpSrc.value = cmpText;
    renderCompare();
    els.cmpSrc.focus();
  });
  els.cmpClear.addEventListener('click', clearB);
  els.cmpSwap.addEventListener('click', swapAB);
  els.cmpModeSide.addEventListener('click', () => setCmpMode('side'));
  els.cmpModeTree.addEventListener('click', () => setCmpMode('tree'));
  els.cmpCopy.addEventListener('click', copyForAI);
  els.cmpByData.addEventListener('click', () => setCmpBy('data'));
  els.cmpByText.addEventListener('click', () => setCmpBy('text'));
  els.cmpWs.addEventListener('click', () => { textWs = !textWs; prefs.textWs = textWs; savePrefs(); cmpStale = true; syncCmpTools(); renderCompare(); });
  els.cmpCase.addEventListener('click', () => { textCase = !textCase; prefs.textCase = textCase; savePrefs(); cmpStale = true; syncCmpTools(); renderCompare(); });
  els.cmpMask.addEventListener('click', () => {
    cmpMask = !cmpMask;
    prefs.cmpMask = cmpMask; savePrefs();
    syncCmpTools();
    if (cmpBy === 'text') { if (txt) renderSideWindow(); }
    else if (cmpRoot) { if (cmpMode === 'side') renderSideWindow(); else { const sel = cmpSel; renderCmpTree(); if (sel && sel.el) dSelect(sel); } }
  });
  els.cmpSide.addEventListener('scroll', queueSide, { passive: true });
  if ('ResizeObserver' in window) new ResizeObserver(() => { if (!els.cmpSide.hidden) queueSide(); }).observe(els.cmpSide);
  els.sideBody.addEventListener('click', (e) => {
    const rowEl = e.target.closest('.srow');
    if (!rowEl) return;
    const row = sideRows[rowEl._i];
    if (row.t) {
      if (row.part === 'gap') { txtGapsOpen.add(row.from); rebuildSide(); return; }
      txtSel = row.i;
      if (txt.ops[row.i].op !== 'eq') {
        let h = 0;
        while (h + 1 < txt.hunks.length && txt.hunks[h + 1] <= row.i) h++;
        cmpIdx = h;
      }
      updatePathBar(); updateCmpStats(); renderSideWindow();
      return;
    }
    if (row.part === 'gap') { sideOnly = false; syncCmpTools(); rebuildSide(); return; }
    const d = row.d;
    if (e.target.closest('[data-tog]') || e.detail === 2) { d.open = row.part !== 'open'; rebuildSide(); }
    cmpSel = d;
    const at = cmpChanges.indexOf(d);
    if (at >= 0) cmpIdx = at;
    updatePathBar(); updateCmpStats(); renderSideWindow();
  });
  els.sideBody.addEventListener('mousedown', (e) => { if (e.detail > 1) e.preventDefault(); });
  els.cmpOnly.addEventListener('click', () => {
    if (cmpMode === 'side' || cmpBy === 'text') { sideOnly = !sideOnly; syncCmpTools(); if (activeDiff()) rebuildSide(); return; }
    onlyChanges = !onlyChanges;
    syncCmpTools();
    if (cmpRoot) { const sel = cmpSel; renderCmpTree(); if (sel && sel.el) dSelect(sel); else dSelect(null); }
  });
  els.cmpNext.addEventListener('click', () => gotoChange(cmpIdx + 1));
  els.cmpPrev.addEventListener('click', () => gotoChange(cmpIdx - 1));

  els.cmpTree.addEventListener('click', (e) => {
    const more = e.target.closest('.more');
    if (more) { dRenderKids(more._dmore); return; }
    const line = e.target.closest('.line');
    if (!line) return;
    const d = line._d;
    if (e.target.closest('[data-tog]') || e.detail === 2) dSetOpen(d, !d.open);
    dSelect(d);
    const at = cmpChanges.indexOf(d);
    if (at >= 0) { cmpIdx = at; updateCmpStats(); }
  });
  els.cmpTree.addEventListener('mousedown', (e) => { if (e.detail > 1) e.preventDefault(); });
  els.cmpTree.addEventListener('keydown', (e) => {
    if (!cmpRoot) return;
    if (!cmpSel || !cmpSel.el) { if (/^Arrow/.test(e.key)) { e.preventDefault(); dSelect(cmpRoot); } return; }
    const lines = Array.from(els.cmpTree.querySelectorAll('.line')).filter((l) => l.offsetParent);
    const i = lines.indexOf(cmpSel.el);
    let target = null;
    if (e.key === 'ArrowDown') target = lines[i + 1];
    else if (e.key === 'ArrowUp') target = lines[i - 1];
    else if (e.key === 'ArrowRight') { if (dVis(cmpSel).length && !cmpSel.open) dSetOpen(cmpSel, true); else target = lines[i + 1]; }
    else if (e.key === 'ArrowLeft') { if (cmpSel.open) dSetOpen(cmpSel, false); else if (cmpSel.p && cmpSel.p.el) target = cmpSel.p.el; }
    else if (e.key === 'Enter' || e.key === ' ') dSetOpen(cmpSel, !cmpSel.open);
    else if (e.key === 'Home') target = lines[0];
    else if (e.key === 'End') target = lines[lines.length - 1];
    else return;
    e.preventDefault();
    if (target) { dSelect(target._d); target.scrollIntoView({ block: 'nearest' }); }
  });

  document.addEventListener('keydown', (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement && document.activeElement.tagName);
    if (e.key === '/' && !typing && doc && view !== 'compare') { e.preventDefault(); els.search.focus(); els.search.select(); }
    if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'f' || e.key === 'F')) {
      e.preventDefault(); toggleFullscreen();
    }
    if (e.key === 'Escape' && maxed && !typing) setMax(false);
    if (view === 'compare' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'n' || e.key === 'N')) {
      e.preventDefault(); gotoChange(cmpIdx + (e.shiftKey ? -1 : 1));
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') { e.preventDefault(); els.file.click(); }
  });

  /* ====================== Toolbar fit ======================
   * The viewer toolbar starts with every label and, only while it doesn't fit, gives labels up one step
   * at a time (see .f-* in style.css), ending with a deliberate two-row layout. Measuring beats fixed
   * breakpoints here: the tools differ per view and the pane can be any width. */
  const FIT_STEPS = ['f-seg', 'f-act', 'f-tgl', 'f-tabs', 'f-two', 'f-tabs2'];
  const toolbarEl = els.viewPane.querySelector('.toolbar');
  const tabsEl = toolbarEl.querySelector('.tabs');
  let fitFrame = 0;
  function fitToolbar() {
    fitFrame = 0;
    toolbarEl.classList.remove(...FIT_STEPS);
    const tray = view === 'compare' ? els.cmpTools : els.treeTools;
    const over = () => [toolbarEl, tray, tabsEl].some((e) => e.scrollWidth > e.clientWidth + 1);
    const used = [];
    for (const step of FIT_STEPS) {
      if (!over()) break;
      toolbarEl.classList.add(step);
      used.push(step);
    }
    // Second pass: a label dropped early may fit again now that later ones are gone. Try to bring
    // each one back (most useful first) and keep it if everything still fits.
    for (const step of ['f-tabs', 'f-seg', 'f-act', 'f-tgl']) {
      if (!used.includes(step) || step === used[used.length - 1]) continue;
      toolbarEl.classList.remove(step);
      if (over()) toolbarEl.classList.add(step);
    }
  }
  const queueFit = () => { if (!fitFrame) fitFrame = requestAnimationFrame(fitToolbar); };
  if ('ResizeObserver' in window) new ResizeObserver(queueFit).observe(els.viewPane);
  window.addEventListener('resize', queueFit);

  /* ====================== Full screen ======================
   * The viewer pane fills the page (works everywhere), and the browser's full screen is requested on top
   * when it is allowed. Leaving either one (button, F or Esc) leaves both. */
  let maxed = false;
  function setMax(on) {
    maxed = on;
    document.body.classList.toggle('maxview', on);
    if (on && document.documentElement.requestFullscreen && !document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {});
    if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
    syncFsBtn();
    if (!els.cmpSide.hidden) queueSide();
  }
  const toggleFullscreen = () => setMax(!maxed);
  els.fsBtn.addEventListener('click', toggleFullscreen);
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && maxed) setMax(false); });
  function syncFsBtn() {
    const on = maxed;
    els.fsBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    els.fsBtn.title = on ? 'Exit full screen (F or Esc)' : 'Full screen (F)';
    els.fsBtn.setAttribute('aria-label', on ? 'Exit full screen' : 'Full screen');
    els.fsBtn.querySelector('use').setAttribute('href', on ? '#i-fs-exit' : '#i-fs');
  }

  /* ====================== Guided tour ======================
   * Starts only when asked: the ? button in the header or the link in the empty viewer. It highlights one
   * part of the screen at a time. Steps whose target isn't on screen right now are skipped, so the tour
   * matches what the person is looking at (e.g. the Compare tools only appear in the Compare view).
   */
  const TOUR = [
    { sel: '.badge', title: 'Your files stay on your device', text: 'Files are read in this tab only, and the page is blocked from sending anything anywhere. No uploads, no tracking.' },
    { sel: '#dropzone', title: 'Add a file', text: 'Drop a file here, paste text, or click Open. JSON, XML, YAML, CSV, TOML, INI and .env files all work.' },
    { sel: '#fmt', title: 'Format', text: 'Detected automatically. If the guess is wrong, pick the right one here.' },
    { sel: '#sampleBtn', title: 'No file handy?', text: 'Load a sample to try everything out.' },
    { sel: '#viewPane .tabs', title: 'Four ways to look at it', text: 'Tree to explore, Table for lists of records, Pretty for formatted text, and Compare to see what changed between two files.' },
    { sel: '.tab[data-view="compare"]', when: () => view !== 'compare', title: 'Compare two files', text: 'Add a second file to see what was added, removed or changed, side by side. Compare the data, even across formats like JSON and YAML, or the text line by line.' },
    { sel: '#treeTools .searchbox', title: 'Search', text: 'Find any key or value. Enter goes to the next match; press / to jump here from anywhere.' },
    { sel: '#pathBar', when: () => view !== 'compare', title: 'Paths', text: 'Select anything in the tree to see its path, like $.orders[0].total. Click the path to copy it.' },
    { sel: '#cmpLoad .cmp-intro', title: 'Add the second file', text: 'The file in the input pane is A. Drop, open or paste B here to compare them.' },
    { sel: '#cmpInfo', title: 'A and B', text: 'A is the file in the input pane, B is the one you added. Swap them, edit B, or remove it here.' },
    { sel: '#cmpBySeg', title: 'Compare data or text', text: 'Data compares meaning: key order and formatting don’t count. Text compares the files line by line and marks the exact characters that changed.' },
    { sel: '#cmpLayoutSeg', title: 'Two ways to see changes', text: 'Side by side shows A and B in columns that scroll together. Changes lists only what’s different, as a tree.' },
    { sel: '#cmpWs', title: 'Ignore spaces and case', text: 'Leave out differences in indentation and spacing, or between upper and lower case.' },
    { sel: '#cmpOnly', title: 'Only changes', text: 'Fold away everything that’s the same, so the differences stand out.' },
    { sel: '#cmpMask', title: 'Hide values', text: 'Show each value’s kind (‹text›, ‹number›) instead of the value, on screen and when copying. Handy for screenshots and sharing.' },
    { sel: '#cmpCopy', title: 'Copy for AI', text: 'Copies a clear list of every change, ready to paste into an AI assistant. It only goes to your clipboard.' },
    { sel: '#cmpNext', title: 'Step through changes', text: 'Jump to the next or previous change. Shortcuts: N and Shift+N.' },
    { sel: '#layoutBtn', title: 'Arrange the panes', text: 'Switch between side by side and stacked. Drag the divider to resize, or hide the input pane with the button next to this one.' },
    { sel: '#fsBtn', title: 'Full screen', text: 'Give the viewer the whole screen. Press F to switch, Esc to leave.' },
    { sel: '#tourBtn', title: 'That’s the tour', text: 'Open it again any time from here.' },
  ];
  let tour = null;

  function onScreen(sel) {
    const el = document.querySelector(sel);
    if (!el || el.closest('[hidden]')) return null;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 ? el : null;
  }

  function startTour() {
    if (tour) return;
    if (maxed) setMax(false);
    const steps = TOUR.filter((s) => (!s.when || s.when()) && onScreen(s.sel));
    if (!steps.length) return;
    const root = document.createElement('div');
    root.className = 'tour';
    const spot = document.createElement('div');
    spot.className = 'tour-spot';
    const tip = document.createElement('div');
    tip.className = 'tour-tip';
    tip.setAttribute('role', 'dialog');
    tip.setAttribute('aria-modal', 'true');
    tip.setAttribute('aria-labelledby', 'tourTitle');
    tip.setAttribute('aria-describedby', 'tourText');
    const count = document.createElement('p'); count.className = 'tour-count';
    const title = document.createElement('h2'); title.id = 'tourTitle';
    const body = document.createElement('p'); body.id = 'tourText'; body.className = 'tour-text';
    const nav = document.createElement('div'); nav.className = 'tour-nav';
    const skip = document.createElement('button'); skip.type = 'button'; skip.className = 'btn ghost sm'; skip.textContent = 'Close';
    const back = document.createElement('button'); back.type = 'button'; back.className = 'btn sm'; back.textContent = 'Back';
    const next = document.createElement('button'); next.type = 'button'; next.className = 'btn sm primary'; next.textContent = 'Next';
    const gap = document.createElement('div'); gap.className = 'spacer';
    nav.append(skip, gap, back, next);
    tip.append(count, title, body, nav);
    root.append(spot, tip);
    document.body.appendChild(root);
    tour = { steps, i: 0, root, spot, tip, count, title, body, back, next, returnTo: document.activeElement };
    skip.addEventListener('click', endTour);
    back.addEventListener('click', () => showTourStep(tour.i - 1));
    next.addEventListener('click', () => (tour.i === tour.steps.length - 1 ? endTour() : showTourStep(tour.i + 1)));
    document.addEventListener('keydown', tourKeys, true);
    window.addEventListener('resize', placeTour);
    showTourStep(0);
  }

  function showTourStep(i) {
    if (!tour || i < 0 || i >= tour.steps.length) return;
    tour.i = i;
    const s = tour.steps[i];
    tour.count.textContent = `${i + 1} of ${tour.steps.length}`;
    tour.title.textContent = s.title;
    tour.body.textContent = s.text;
    tour.back.disabled = i === 0;
    tour.next.textContent = i === tour.steps.length - 1 ? 'Done' : 'Next';
    const el = document.querySelector(s.sel);
    if (el) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    placeTour();
    tour.next.focus();
  }

  function placeTour() {
    if (!tour) return;
    const el = document.querySelector(tour.steps[tour.i].sel);
    if (!el) return;
    const r = el.getBoundingClientRect();
    const pad = 6, gapPx = 12, edge = 12;
    const vw = window.innerWidth, vh = window.innerHeight;
    Object.assign(tour.spot.style, {
      left: (r.left - pad) + 'px', top: (r.top - pad) + 'px', width: (r.width + pad * 2) + 'px', height: (r.height + pad * 2) + 'px',
    });
    const tw = Math.min(340, vw - edge * 2);
    tour.tip.style.width = tw + 'px';
    const th = tour.tip.offsetHeight;
    let top = r.bottom + pad + gapPx;                                // below the target…
    if (top + th > vh - edge) top = r.top - pad - gapPx - th;        // …or above it…
    if (top < edge) top = Math.min(vh - th - edge, Math.max(edge, r.top + pad + gapPx)); // …or over a tall target
    let left = r.left + r.width / 2 - tw / 2;
    left = Math.max(edge, Math.min(vw - tw - edge, left));
    tour.tip.style.left = left + 'px';
    tour.tip.style.top = top + 'px';
  }

  function tourKeys(e) {
    if (!tour) return;
    e.stopPropagation(); // the page's own shortcuts (F, N, /) stay quiet during the tour
    if (e.key === 'Escape') { e.preventDefault(); endTour(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); tour.next.click(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); showTourStep(tour.i - 1); }
    else if (e.key === 'Tab') {
      const items = [...tour.tip.querySelectorAll('button:not(:disabled)')];
      const at = items.indexOf(document.activeElement);
      e.preventDefault();
      items[(at + (e.shiftKey ? -1 : 1) + items.length) % items.length].focus();
    }
  }

  function endTour() {
    if (!tour) return;
    document.removeEventListener('keydown', tourKeys, true);
    window.removeEventListener('resize', placeTour);
    tour.root.remove();
    const back = tour.returnTo;
    tour = null;
    if (back && back.focus && document.contains(back)) back.focus();
  }

  els.tourBtn.addEventListener('click', startTour);
  els.tourLink.addEventListener('click', startTour);

  /* ====================== Start ====================== */
  applyLayout();
  cmpMode = prefs.cmpMode === 'tree' ? 'tree' : 'side';
  cmpMask = !!prefs.cmpMask;
  cmpBy = prefs.cmpBy === 'text' ? 'text' : 'data';
  textWs = !!prefs.textWs;
  textCase = !!prefs.textCase;
  syncCmpTools();
  refreshTools();
  updateSrcInfo();
  showBody();

  // ?sample=yaml (etc.) opens a built-in sample, for demo links. Only names from SAMPLES are accepted.
  const sampleParam = new URLSearchParams(location.search).get('sample');
  if (sampleParam && Object.prototype.hasOwnProperty.call(SAMPLES, sampleParam)) {
    els.fmt.value = sampleParam;
    loadSample();
    const v = new URLSearchParams(location.search).get('view');
    if (v === 'table' || v === 'text' || v === 'compare') setView(v);
  }

  // Installed app: files opened with "Open with → Offline Data Viewer" arrive here.
  if ('launchQueue' in window) {
    window.launchQueue.setConsumer(async (params) => {
      if (params.files && params.files.length) readFile(await params.files[0].getFile());
    });
  }

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
})();
