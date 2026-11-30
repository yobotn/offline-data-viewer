/* Offline Data Viewer
 * Everything runs in this tab. Files are read with FileReader; nothing is sent anywhere.
 * The page's Content-Security-Policy (connect-src 'none') blocks fetch/XHR/WebSocket as a second guard.
 * All user data is inserted with textContent / createTextNode only, never innerHTML.
 */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const els = {
    file: $('file'), pasteBtn: $('pasteBtn'), clearBtn: $('clearBtn'),
    drop: $('drop'), pasteArea: $('pasteArea'), pasteText: $('pasteText'),
    parsePaste: $('parsePaste'), cancelPaste: $('cancelPaste'),
    viewer: $('viewer'), meta: $('meta'), search: $('search'), hits: $('hits'),
    prevHit: $('prevHit'), nextHit: $('nextHit'), expandAll: $('expandAll'), collapseAll: $('collapseAll'),
    pathBar: $('pathBar'), error: $('error'), tree: $('tree'), raw: $('raw'),
  };

  const CHUNK = 500;            // children rendered per batch
  const EXPAND_BUDGET = 20000;  // max nodes opened by "Expand all"

  let state = null; // { format, root, name, size, count }
  let query = '';
  let hits = [];
  let hitIdx = -1;
  let selected = null;
  let view = 'tree';

  /* ---------- model ----------
   * node: { k: key/tag, t: type, v: primitive value, c: children[], a: attrs[[name,val]], p: parent, i: index, open, el, box, shown }
   * JSON types: obj, arr, str, num, bool, null
   * XML types: el, text, cdata, comment, pi, doctype
   */
  class RawNum { constructor(s) { this.s = s; } }

  function parseJSONText(text) {
    // Preserve integers beyond 2^53 using the reviver's source access when the browser supports it.
    const reviver = (key, val, ctx) => {
      if (typeof val === 'number' && ctx && typeof ctx.source === 'string' && String(val) !== ctx.source) {
        return new RawNum(ctx.source);
      }
      return val;
    };
    return JSON.parse(text, reviver);
  }

  function jsonToModel(val, key, parent, index) {
    const n = { k: key, p: parent, i: index };
    if (val instanceof RawNum) { n.t = 'num'; n.v = val.s; }
    else if (Array.isArray(val)) { n.t = 'arr'; n.c = val.map((x, i) => jsonToModel(x, i, n, i)); }
    else if (val === null) { n.t = 'null'; n.v = 'null'; }
    else if (typeof val === 'object') {
      n.t = 'obj'; n.c = [];
      let i = 0;
      for (const k of Object.keys(val)) { n.c.push(jsonToModel(val[k], k, n, i++)); }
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
      case 1: { // element
        n.t = 'el'; n.k = dom.nodeName;
        n.a = Array.from(dom.attributes, (at) => [at.name, at.value]);
        n.c = [];
        let i = 0;
        for (const ch of dom.childNodes) {
          if (ch.nodeType === 3 && !ch.nodeValue.trim()) continue; // skip whitespace-only text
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
      case 9: { // document
        n.t = 'doc'; n.c = [];
        let i = 0;
        for (const ch of dom.childNodes) { const m = xmlToModel(ch, n, i); if (m) { n.c.push(m); i++; } }
        return n;
      }
      default: return null;
    }
  }

  function parseXMLText(text) {
    // DOMParser does not fetch external entities/DTDs, and scripts in the parsed document never run.
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    const err = doc.getElementsByTagName('parsererror')[0];
    if (err) throw new Error('XML parse error:\n' + err.textContent.trim());
    return xmlToModel(doc, null, 0);
  }

  function detectAndParse(text, name) {
    const t = text.replace(/^﻿/, '').trim();
    if (!t) throw new Error('The file is empty.');
    const lower = (name || '').toLowerCase();
    const looksXML = t[0] === '<' || /\.(xml|svg|xsd|xsl|xslt|rss|atom|plist|kml|gpx)$/.test(lower);
    if (looksXML) return { format: 'XML', root: parseXMLText(t) };
    try {
      return { format: 'JSON', root: jsonToModel(parseJSONText(t), null, null, 0) };
    } catch (e) {
      // Fall back to JSON Lines (one JSON value per line).
      const lines = t.split(/\r?\n/).filter((l) => l.trim());
      if (lines.length > 1) {
        try {
          const arr = lines.map((l) => parseJSONText(l));
          return { format: 'JSON Lines', root: jsonToModel(arr, null, null, 0) };
        } catch (_) { /* report the original error */ }
      }
      throw new Error('JSON parse error: ' + e.message);
    }
  }

  function countNodes(n) {
    let c = 1;
    if (n.c) for (const ch of n.c) c += countNodes(ch);
    return c;
  }

  /* ---------- paths ---------- */
  const IDENT = /^[A-Za-z_$][\w$]*$/;
  function pathOf(n) {
    const parts = [];
    if (state.format === 'XML') {
      for (let x = n; x && x.t !== 'doc'; x = x.p) {
        if (x.t === 'el') {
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

  /* ---------- rendering ---------- */
  function span(cls, text) {
    const s = document.createElement('span');
    if (cls) s.className = cls;
    if (text != null) appendHL(s, String(text));
    return s;
  }

  // Append text, wrapping query matches in <mark>. Uses text nodes only.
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
    line._node = n;
    const tog = span('tog' + (isContainer(n) ? '' : ' leaf'), isContainer(n) ? (n.open ? '▾' : '▸') : ' ');
    tog.dataset.tog = '1';
    line.appendChild(tog);

    if (state.format === 'XML') renderXMLLine(line, n);
    else renderJSONLine(line, n);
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
    const only = n.c.length === 1 && (n.c[0].t === 'text' || n.c[0].t === 'cdata') ? n.c[0] : null;
    if (n.c.length === 0) { line.appendChild(span('p', ' />')); return; }
    line.appendChild(span('p', '>'));
    if (only && !n.open) {
      line.appendChild(span('s', only.v));
      line.appendChild(span('p', '</'));
      line.appendChild(span('t', n.k));
      line.appendChild(span('p', '>'));
    } else if (!n.open) {
      line.appendChild(span('summary', ' ' + summary(n)));
    }
  }

  function renderNode(n) {
    const wrap = document.createElement('div');
    wrap.className = 'node';
    n.el = renderLine(n);
    if (n === selected) n.el.classList.add('selected');
    wrap.appendChild(n.el);
    n.box = null; n.shown = 0;
    if (isContainer(n)) {
      n.box = document.createElement('div');
      wrap.appendChild(n.box);
      if (n.open) renderChildren(n);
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
      more.textContent = `Show ${Math.min(CHUNK, n.c.length - n.shown)} more (${n.c.length - n.shown} remaining)`;
      more._more = n;
      frag.appendChild(more);
    }
    n.box.appendChild(frag);
  }

  function refreshLine(n) {
    if (!n.el) return;
    const fresh = renderLine(n);
    if (n === selected) fresh.classList.add('selected');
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
    if (!state) return;
    els.tree.appendChild(renderNode(state.root));
    markCurrentHit();
  }

  // Make sure node n is in the DOM: open ancestors and render enough siblings.
  function reveal(n) {
    const chain = [];
    for (let x = n.p; x; x = x.p) chain.unshift(x);
    for (const a of chain) {
      if (!a.open) setOpen(a, true);
    }
    for (let x = n; x.p; x = x.p) {
      if (x.p.shown <= x.i) renderChildren(x.p, x.i + 1);
    }
  }

  function select(n) {
    if (selected && selected.el) selected.el.classList.remove('selected');
    selected = n;
    if (n && n.el) n.el.classList.add('selected');
    els.pathBar.textContent = n ? pathOf(n) : 'Click a node to see its path';
  }

  /* ---------- search ---------- */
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
    if (query && state) {
      const stack = [state.root];
      while (stack.length) {
        const n = stack.pop();
        if (nodeMatches(n)) hits.push(n);
        if (n.c) for (let i = n.c.length - 1; i >= 0; i--) stack.push(n.c[i]);
      }
    }
    renderTree();
    if (hits.length) gotoHit(0); else updateHitLabel();
  }

  function updateHitLabel() {
    els.hits.textContent = query ? (hits.length ? `${hitIdx + 1} / ${hits.length}` : 'no matches') : '';
  }

  function markCurrentHit() {
    els.tree.querySelectorAll('.line.cur-hit').forEach((e) => e.classList.remove('cur-hit'));
    els.tree.querySelectorAll('mark.cur').forEach((e) => e.classList.remove('cur'));
    const n = hits[hitIdx];
    if (n && n.el) n.el.querySelectorAll('mark').forEach((m) => m.classList.add('cur'));
  }

  function gotoHit(i) {
    if (!hits.length) return;
    hitIdx = (i + hits.length) % hits.length;
    const n = hits[hitIdx];
    reveal(n);
    select(n);
    markCurrentHit();
    updateHitLabel();
    if (n.el) n.el.scrollIntoView({ block: 'center' });
  }

  /* ---------- raw serialization ---------- */
  function toJSON(n, ind) {
    const pad = '  '.repeat(ind), pad1 = '  '.repeat(ind + 1);
    switch (n.t) {
      case 'obj': return n.c.length ? '{\n' + n.c.map((c) => pad1 + JSON.stringify(c.k) + ': ' + toJSON(c, ind + 1)).join(',\n') + '\n' + pad + '}' : '{}';
      case 'arr': return n.c.length ? '[\n' + n.c.map((c) => pad1 + toJSON(c, ind + 1)).join(',\n') + '\n' + pad + ']' : '[]';
      case 'str': return JSON.stringify(n.v);
      default: return n.v;
    }
  }

  const escXML = (s, attr) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(attr ? /"/g : /$^/, '&quot;');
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

  function renderRaw() {
    if (!state) { els.raw.textContent = ''; return; }
    els.raw.textContent = state.format === 'XML' ? toXML(state.root, 0) : toJSON(state.root, 0);
  }

  /* ---------- load / clear ---------- */
  function fmtSize(b) {
    if (b < 1024) return b + ' B';
    if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
    return (b / 1048576).toFixed(1) + ' MB';
  }

  function load(text, name, size) {
    clearData();
    els.drop.hidden = true; els.pasteArea.hidden = true; els.viewer.hidden = false;
    els.clearBtn.disabled = false;
    try {
      const parsed = detectAndParse(text, name);
      state = { ...parsed, name, size };
      state.count = countNodes(state.root);
      state.root.open = true;
      // Open the first couple of levels by default.
      if (state.root.c) for (const c of state.root.c) if (state.root.c.length <= 50) c.open = true;
      els.meta.textContent = `${name} · ${state.format} · ${fmtSize(size)} · ${state.count.toLocaleString()} nodes`;
      if (view === 'raw') renderRaw();
      renderTree();
    } catch (e) {
      els.meta.textContent = `${name} · ${fmtSize(size)}`;
      els.error.textContent = e.message;
      els.error.hidden = false;
    }
  }

  function clearData() {
    state = null; selected = null; hits = []; hitIdx = -1; query = '';
    els.search.value = ''; els.hits.textContent = '';
    els.tree.textContent = ''; els.raw.textContent = '';
    els.error.hidden = true; els.error.textContent = '';
    els.pathBar.textContent = 'Click a node to see its path';
    els.meta.textContent = '';
  }

  function readFile(f) {
    if (!f) return;
    const r = new FileReader();
    r.onload = () => load(String(r.result), f.name, f.size);
    r.onerror = () => { els.error.textContent = 'Could not read file.'; els.error.hidden = false; };
    r.readAsText(f);
  }

  /* ---------- events ---------- */
  els.file.addEventListener('change', () => { readFile(els.file.files[0]); els.file.value = ''; });

  ['dragenter', 'dragover'].forEach((ev) => document.addEventListener(ev, (e) => {
    e.preventDefault();
    els.drop.classList.add('over');
  }));
  ['dragleave', 'drop'].forEach((ev) => document.addEventListener(ev, (e) => {
    e.preventDefault();
    if (ev === 'dragleave' && e.relatedTarget) return;
    els.drop.classList.remove('over');
  }));
  document.addEventListener('drop', (e) => {
    const f = e.dataTransfer && e.dataTransfer.files[0];
    if (f) readFile(f);
  });

  els.pasteBtn.addEventListener('click', () => {
    els.drop.hidden = true; els.viewer.hidden = true; els.pasteArea.hidden = false;
    els.pasteText.focus();
  });
  els.cancelPaste.addEventListener('click', () => {
    els.pasteText.value = '';
    els.pasteArea.hidden = true;
    if (state || !els.error.hidden) els.viewer.hidden = false; else els.drop.hidden = false;
  });
  els.parsePaste.addEventListener('click', () => {
    const t = els.pasteText.value;
    els.pasteText.value = '';
    load(t, 'pasted text', new Blob([t]).size);
  });

  els.clearBtn.addEventListener('click', () => {
    clearData();
    els.viewer.hidden = true; els.pasteArea.hidden = true; els.drop.hidden = false;
    els.clearBtn.disabled = true;
  });

  els.tree.addEventListener('click', (e) => {
    const more = e.target.closest('.more');
    if (more) { renderChildren(more._more); return; }
    const line = e.target.closest('.line');
    if (!line) return;
    const n = line._node;
    if (e.target.closest('[data-tog]') || e.detail === 2) setOpen(n, !n.open);
    select(n);
  });
  els.tree.addEventListener('dblclick', (e) => e.preventDefault());

  els.tree.addEventListener('keydown', (e) => {
    if (!selected) return;
    const lines = Array.from(els.tree.querySelectorAll('.line')).filter((l) => l.offsetParent);
    const i = lines.indexOf(selected.el);
    let target = null;
    if (e.key === 'ArrowDown') target = lines[i + 1];
    else if (e.key === 'ArrowUp') target = lines[i - 1];
    else if (e.key === 'ArrowRight') { setOpen(selected, true); e.preventDefault(); return; }
    else if (e.key === 'ArrowLeft') {
      if (selected.open) setOpen(selected, false);
      else if (selected.p && selected.p.el) target = selected.p.el;
      e.preventDefault();
      if (!target) return;
    } else return;
    e.preventDefault();
    if (target) { select(target._node); target.scrollIntoView({ block: 'nearest' }); }
  });

  els.pathBar.addEventListener('click', () => {
    if (!selected || !navigator.clipboard) return;
    navigator.clipboard.writeText(els.pathBar.textContent).then(() => {
      const t = els.pathBar.textContent;
      els.pathBar.textContent = 'Copied: ' + t;
      setTimeout(() => { if (els.pathBar.textContent === 'Copied: ' + t) els.pathBar.textContent = t; }, 1200);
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
    }
  });
  els.nextHit.addEventListener('click', () => gotoHit(hitIdx + 1));
  els.prevHit.addEventListener('click', () => gotoHit(hitIdx - 1));

  els.expandAll.addEventListener('click', () => {
    if (!state) return;
    let budget = EXPAND_BUDGET;
    const queue = [state.root];
    while (queue.length && budget > 0) {
      const n = queue.shift();
      if (!isContainer(n)) continue;
      n.open = true;
      budget -= n.c.length;
      for (const c of n.c) queue.push(c);
    }
    renderTree();
    if (budget <= 0) els.meta.textContent = els.meta.textContent.replace(/ · partially expanded$/, '') + ' · partially expanded';
  });
  els.collapseAll.addEventListener('click', () => {
    if (!state) return;
    const stack = [state.root];
    while (stack.length) { const n = stack.pop(); n.open = false; if (n.c) stack.push(...n.c); }
    state.root.open = true;
    renderTree();
  });

  document.querySelectorAll('.tab').forEach((tab) => tab.addEventListener('click', () => {
    view = tab.dataset.view;
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === tab));
    els.tree.hidden = view !== 'tree';
    els.raw.hidden = view !== 'raw';
    if (view === 'raw') renderRaw();
  }));

  /* ---------- offline support ---------- */
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
})();
