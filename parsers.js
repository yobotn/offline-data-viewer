/* Offline Data Viewer: dependency-free parsers for YAML, TOML, CSV/TSV, INI/.properties and .env.
 * Every parser returns plain JavaScript values. Nothing here touches the network or the DOM.
 * They cover the syntax real-world files use; see README for known limits.
 */
(function (root) {
  'use strict';

  // Marks an integer too large for a JS number; keeps its exact digits.
  class RawNum { constructor(s) { this.s = s; } toString() { return this.s; } }

  /* ===================== CSV / TSV ===================== */
  function detectDelimiter(text) {
    const sample = text.split(/\r?\n/).slice(0, 10);
    let best = ',', bestScore = 0;
    for (const d of [',', '\t', ';', '|']) {
      const counts = sample.map((l) => countOutsideQuotes(l, d)).filter((c, i) => sample[i].trim());
      if (!counts.length || counts[0] === 0) continue;
      const same = counts.filter((c) => c === counts[0]).length;
      const score = counts[0] * (same / counts.length);
      if (score > bestScore) { bestScore = score; best = d; }
    }
    return best;
  }
  function countOutsideQuotes(line, d) {
    let n = 0, q = false;
    for (const ch of line) { if (ch === '"') q = !q; else if (ch === d && !q) n++; }
    return n;
  }

  function parseCSVRows(text, delim) {
    const rows = []; let row = []; let field = ''; let q = false; let i = 0;
    const n = text.length;
    while (i < n) {
      const ch = text[i];
      if (q) {
        if (ch === '"') {
          if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
          q = false; i++; continue;
        }
        field += ch; i++; continue;
      }
      if (ch === '"' && field === '') { q = true; i++; continue; }
      if (ch === delim) { row.push(field); field = ''; i++; continue; }
      if (ch === '\r' || ch === '\n') {
        row.push(field); rows.push(row); row = []; field = '';
        if (ch === '\r' && text[i + 1] === '\n') i++;
        i++; continue;
      }
      field += ch; i++;
    }
    if (q) throw new Error('CSV: unclosed quoted field');
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows.filter((r) => !(r.length === 1 && r[0] === ''));
  }

  function parseCSV(text, delim) {
    delim = delim || detectDelimiter(text);
    const rows = parseCSVRows(text, delim);
    if (!rows.length) return [];
    const seen = {};
    const head = rows[0].map((h, i) => {
      let k = h.trim() || `column_${i + 1}`;
      if (seen[k]) k = `${k}_${++seen[k]}`; else seen[k] = 1;
      return k;
    });
    return rows.slice(1).map((r) => {
      const o = {};
      const width = Math.max(head.length, r.length);
      for (let i = 0; i < width; i++) o[head[i] || `column_${i + 1}`] = r[i] === undefined ? '' : r[i];
      return o;
    });
  }

  /* ===================== .env ===================== */
  function unquoteEnv(v) {
    v = v.trim();
    const q = v[0];
    if (q === '"' || q === "'" || q === '`') {
      let j = 1;
      for (; j < v.length; j++) { if (q === '"' && v[j] === '\\') { j++; continue; } if (v[j] === q) break; }
      const body = v.slice(1, j);
      if (q !== '"') return body;
      return body.replace(/\\(.)/g, (_, c) => ({ n: '\n', t: '\t', r: '\r' }[c] || c));
    }
    return v.replace(/\s+#.*$/, '');
  }
  function parseEnv(text) {
    const out = {};
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim() || /^\s*#/.test(line)) continue;
      const m = /^\s*(?:export\s+)?([A-Za-z_][\w.\-]*)\s*=\s*(.*)$/.exec(line);
      if (!m) throw new Error(`.env: cannot parse line ${i + 1}`);
      let v = m[2];
      // Multi-line double-quoted values.
      if (v.trim()[0] === '"' && !/"\s*(#.*)?$/.test(v.trim().slice(1))) {
        while (i + 1 < lines.length) { v += '\n' + lines[++i]; if (/"\s*(#.*)?$/.test(lines[i])) break; }
        v = v.replace(/"\s*#.*$/, '"');
      }
      out[m[1]] = unquoteEnv(v);
    }
    return out;
  }

  /* ===================== INI / .properties ===================== */
  function parseINI(text) {
    const out = {};
    let cur = out;
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      let line = lines[i];
      while (/\\$/.test(line) && i + 1 < lines.length) line = line.slice(0, -1) + lines[++i].trimStart();
      const t = line.trim();
      if (!t || t[0] === ';' || t[0] === '#' || t[0] === '!') continue;
      const sec = /^\[([^\]]+)\]\s*([;#].*)?$/.exec(t);
      if (sec) {
        const name = sec[1].trim();
        cur = out[name] && typeof out[name] === 'object' ? out[name] : (out[name] = {});
        continue;
      }
      const m = /^([^=:]+?)\s*[=:]\s*(.*)$/.exec(t);
      const key = m ? m[1].trim() : t;
      let val = m ? m[2] : '';
      val = val.replace(/\s+[;#].*$/, '');
      if (/^".*"$|^'.*'$/.test(val)) val = val.slice(1, -1);
      if (key.endsWith('[]')) { const k = key.slice(0, -2); (Array.isArray(cur[k]) ? cur[k] : (cur[k] = [])).push(val); }
      else cur[key] = val;
    }
    return out;
  }

  /* ===================== TOML ===================== */
  function parseTOML(src) {
    let i = 0;
    const n = src.length;
    const out = {};
    let cur = out;
    const defined = new Set();
    const err = (msg) => {
      const line = src.slice(0, i).split('\n').length;
      throw new Error(`TOML line ${line}: ${msg}`);
    };
    const ws = () => { while (i < n && (src[i] === ' ' || src[i] === '\t')) i++; };
    const comment = () => { if (src[i] === '#') while (i < n && src[i] !== '\n') i++; };
    const wsnl = () => { for (;;) { ws(); comment(); if (src[i] === '\n' || src[i] === '\r') { i++; continue; } break; } };
    const eol = () => { ws(); comment(); if (i < n && src[i] !== '\n' && src[i] !== '\r') err('expected end of line'); };

    function basicString() {
      let s = '';
      i++;
      while (i < n && src[i] !== '"') {
        if (src[i] === '\n') err('newline in string');
        if (src[i] === '\\') s += escape(); else s += src[i++];
      }
      if (src[i] !== '"') err('unterminated string');
      i++;
      return s;
    }
    function escape() {
      i++;
      const c = src[i++];
      const map = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\', e: '\x1b' };
      if (c in map) return map[c];
      if (c === 'u' || c === 'U') {
        const len = c === 'u' ? 4 : 8;
        const hex = src.slice(i, i + len);
        if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length !== len) err('bad unicode escape');
        i += len;
        return String.fromCodePoint(parseInt(hex, 16));
      }
      err('bad escape \\' + c);
    }
    function multiBasic() {
      i += 3;
      if (src[i] === '\r') i++;
      if (src[i] === '\n') i++;
      let s = '';
      while (i < n) {
        if (src.startsWith('"""', i)) {
          let q = 3; while (src[i + q] === '"' && q < 5) q++;
          s += '"'.repeat(q - 3); i += q; return s;
        }
        if (src[i] === '\\') {
          if (/^\\[ \t]*\r?\n/.test(src.slice(i, i + 256))) {
            i++; while (i < n && /\s/.test(src[i])) i++; continue;
          }
          s += escape(); continue;
        }
        s += src[i++];
      }
      err('unterminated multi-line string');
    }
    function literalString() {
      i++;
      const end = src.indexOf("'", i);
      const nl = src.indexOf('\n', i);
      if (end === -1 || (nl !== -1 && nl < end)) err('unterminated literal string');
      const s = src.slice(i, end); i = end + 1; return s;
    }
    function multiLiteral() {
      i += 3;
      if (src[i] === '\r') i++;
      if (src[i] === '\n') i++;
      const end = src.indexOf("'''", i);
      if (end === -1) err('unterminated multi-line literal string');
      let q = 3; while (src[end + q] === "'" && q < 5) q++;
      const s = src.slice(i, end) + "'".repeat(q - 3); i = end + q; return s;
    }
    function key() {
      ws();
      if (src[i] === '"') return basicString();
      if (src[i] === "'") return literalString();
      const m = /^[A-Za-z0-9_-]+/.exec(src.slice(i, i + 256));
      if (!m) err('expected key');
      i += m[0].length;
      return m[0];
    }
    function dottedKey() {
      const parts = [key()];
      for (;;) { ws(); if (src[i] === '.') { i++; parts.push(key()); } else break; }
      return parts;
    }
    function value() {
      ws();
      const c = src[i];
      if (src.startsWith('"""', i)) return multiBasic();
      if (src.startsWith("'''", i)) return multiLiteral();
      if (c === '"') return basicString();
      if (c === "'") return literalString();
      if (c === '[') return array();
      if (c === '{') return inlineTable();
      const rest = src.slice(i, i + 64);
      let m;
      if ((m = /^(true|false)(?![\w-])/.exec(rest))) { i += m[0].length; return m[0] === 'true'; }
      if ((m = /^\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:[Zz]|[+-]\d{2}:\d{2})?)?/.exec(rest)) ||
          (m = /^\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?/.exec(rest))) { i += m[0].length; return m[0]; }
      if ((m = /^[+-]?(inf|nan)(?![\w])/.exec(rest))) { i += m[0].length; return m[1] === 'nan' ? NaN : (m[0][0] === '-' ? -Infinity : Infinity); }
      if ((m = /^0x[0-9A-Fa-f_]+|^0o[0-7_]+|^0b[01_]+/.exec(rest))) { i += m[0].length; return parseIntBig(m[0].replace(/_/g, '')); }
      if ((m = /^[+-]?\d[\d_]*(\.\d[\d_]*)?([eE][+-]?\d[\d_]*)?/.exec(rest))) {
        i += m[0].length;
        const s = m[0].replace(/_/g, '');
        if (!m[1] && !m[2]) return parseIntBig(s);
        return parseFloat(s);
      }
      err('invalid value');
    }
    function parseIntBig(s) {
      let v;
      if (/^0[xob]/.test(s)) v = Number(s); else v = Number(s);
      if (!Number.isSafeInteger(v)) { try { return new RawNum(BigInt(s).toString()); } catch (_) { return v; } }
      return v;
    }
    function array() {
      i++;
      const arr = [];
      for (;;) {
        wsnl();
        if (src[i] === ']') { i++; return arr; }
        arr.push(value());
        wsnl();
        if (src[i] === ',') { i++; continue; }
        if (src[i] === ']') { i++; return arr; }
        err('expected , or ] in array');
      }
    }
    function inlineTable() {
      i++;
      const t = {};
      ws();
      if (src[i] === '}') { i++; return t; }
      for (;;) {
        wsnl();
        if (src[i] === '}') { i++; return t; }
        const k = dottedKey();
        ws(); if (src[i] !== '=') err('expected ='); i++;
        assign(t, k, value());
        wsnl();
        if (src[i] === ',') { i++; continue; }
        if (src[i] === '}') { i++; return t; }
        err('expected , or } in inline table');
      }
    }
    function assign(obj, parts, v) {
      let o = obj;
      for (let j = 0; j < parts.length - 1; j++) {
        const p = parts[j];
        if (o[p] === undefined) o[p] = {};
        else if (typeof o[p] !== 'object' || Array.isArray(o[p])) err(`key "${p}" is not a table`);
        o = o[p];
      }
      const last = parts[parts.length - 1];
      if (Object.prototype.hasOwnProperty.call(o, last)) err(`duplicate key "${last}"`);
      o[last] = v;
    }
    function tableAt(parts, isArray) {
      let o = out;
      for (let j = 0; j < parts.length; j++) {
        const p = parts[j];
        const last = j === parts.length - 1;
        if (last && isArray) {
          if (o[p] === undefined) o[p] = [];
          if (!Array.isArray(o[p])) err(`"${p}" is not an array of tables`);
          const t = {}; o[p].push(t); return t;
        }
        if (o[p] === undefined) o[p] = {};
        let next = o[p];
        if (Array.isArray(next)) next = next[next.length - 1];
        if (typeof next !== 'object' || next === null) err(`key "${p}" is not a table`);
        o = next;
      }
      const id = parts.join('\u0000');
      if (defined.has(id)) err(`table [${parts.join('.')}] defined twice`);
      defined.add(id);
      return o;
    }

    while (i < n) {
      wsnl();
      if (i >= n) break;
      if (src.startsWith('[[', i)) {
        i += 2; const parts = dottedKey(); ws();
        if (!src.startsWith(']]', i)) err('expected ]]');
        i += 2; eol(); cur = tableAt(parts, true);
      } else if (src[i] === '[') {
        i++; const parts = dottedKey(); ws();
        if (src[i] !== ']') err('expected ]');
        i++; eol(); cur = tableAt(parts, false);
      } else {
        const parts = dottedKey(); ws();
        if (src[i] !== '=') err('expected = after key');
        i++;
        assign(cur, parts, value());
        eol();
      }
    }
    return out;
  }

  /* ===================== YAML (practical subset) =====================
   * Supports: block mappings and sequences, nested "- key: value" items, flow [..] {..} (multi-line),
   * single/double quoted strings, literal | and folded > blocks with chomping, comments,
   * anchors &a / aliases *a / merge keys <<, tags (ignored), multiple documents (---).
   */
  function parseYAML(text) {
    const anchors = {};
    const docs = splitDocs(text.replace(/^﻿/, ''));
    const vals = docs.map((d) => parseDoc(d, anchors));
    return vals.length === 1 ? vals[0] : vals;
  }

  function splitDocs(text) {
    const lines = text.split(/\r?\n/);
    const docs = []; let cur = []; let started = false;
    for (const l of lines) {
      if (/^---(\s|$)/.test(l)) {
        if (started || cur.some((x) => x.trim() && !/^\s*#/.test(x))) docs.push(cur);
        cur = []; started = true;
        const rest = l.slice(3).trim();
        if (rest && rest[0] !== '#') cur.push(rest);
        continue;
      }
      if (/^\.\.\.(\s|$)/.test(l)) { docs.push(cur); cur = []; started = false; continue; }
      if (/^%/.test(l) && !started) continue; // directives
      cur.push(l);
    }
    if (cur.some((x) => x.trim() && !/^\s*#/.test(x)) || !docs.length) docs.push(cur);
    return docs;
  }

  function stripComment(s) {
    let q = null;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) { if (c === q) { if (q === "'" && s[i + 1] === "'") { i++; continue; } q = null; } else if (c === '\\' && q === '"') i++; continue; }
      if ((c === '"' || c === "'") && (i === 0 || /[\s\[{,:-]/.test(s[i - 1]))) { q = c; continue; }
      if (c === '#' && (i === 0 || /\s/.test(s[i - 1]))) return s.slice(0, i).replace(/\s+$/, '');
    }
    return s.replace(/\s+$/, '');
  }

  function parseDoc(rawLines, anchors) {
    // Keep raw lines (block scalars need them) and a cleaned view.
    const L = rawLines.map((raw, idx) => {
      const clean = stripComment(raw);
      return { raw, text: clean, indent: clean.search(/\S/), blank: !clean.trim(), no: idx + 1 };
    });
    let p = 0;
    const err = (msg, line) => { throw new Error(`YAML line ${(line || L[Math.min(p, L.length - 1)] || { no: 0 }).no}: ${msg}`); };
    const skip = () => { while (p < L.length && L[p].blank) p++; };

    skip();
    if (p >= L.length) return null;
    const v = parseBlock(L[p].indent);
    skip();
    if (p < L.length) err('unexpected content (check indentation)');
    return v;

    function parseBlock(indent) {
      skip();
      if (p >= L.length) return null;
      const ln = L[p];
      const t = ln.text.slice(ln.indent);
      if (t === '-' || t.startsWith('- ')) return parseSeq(ln.indent);
      if (isMapLine(t)) return parseMap(ln.indent);
      // Scalar or flow spanning possibly multiple lines.
      return parseInlineValue(t, ln.indent - 1, ln);
    }

    function isMapLine(t) {
      return splitKey(t) !== null;
    }

    // Returns [key, rest] if t starts with a mapping key.
    function splitKey(t) {
      let m;
      if (t[0] === '"' || t[0] === "'") {
        const q = t[0]; let j = 1;
        for (; j < t.length; j++) { if (t[j] === '\\' && q === '"') { j++; continue; } if (t[j] === q) { if (q === "'" && t[j + 1] === "'") { j++; continue; } break; } }
        const after = t.slice(j + 1);
        m = /^\s*:(\s|$)/.exec(after);
        if (!m) return null;
        return [parseScalar(t.slice(0, j + 1)), after.slice(m[0].length).trim()];
      }
      if (t[0] === '?' && (t[1] === ' ' || t.length === 1)) return [t.slice(2).trim(), ''];
      if (/^[\[{]/.test(t)) return null;
      m = /^([^#]*?)\s*:(\s|$)/.exec(t);
      if (!m || !m[1]) return null;
      return [m[1].replace(/^!\S+\s+/, ''), t.slice(m[0].length).trim()];
    }

    function parseMap(indent) {
      const obj = {};
      while (p < L.length) {
        skip();
        if (p >= L.length) break;
        const ln = L[p];
        if (ln.indent < indent) break;
        if (ln.indent > indent) err('bad indentation');
        const t = ln.text.slice(indent);
        if (t === '-' || t.startsWith('- ')) break;
        const kv = splitKey(t);
        if (!kv) err('expected "key: value"');
        const [k, rest] = kv;
        p++;
        const v = parseValueAfter(rest, indent, ln, true);
        if (k === '<<') {
          const src = Array.isArray(v) ? v : [v];
          for (const s of src) if (s && typeof s === 'object') for (const kk of Object.keys(s)) if (!(kk in obj)) obj[kk] = s[kk];
        } else obj[k] = v;
      }
      return obj;
    }

    function parseSeq(indent) {
      const arr = [];
      while (p < L.length) {
        skip();
        if (p >= L.length) break;
        const ln = L[p];
        if (ln.indent < indent) break;
        if (ln.indent > indent) err('bad indentation in list');
        const t = ln.text.slice(indent);
        if (!(t === '-' || t.startsWith('- '))) break;
        const rest = t.slice(1).replace(/^\s+/, '');
        const restCol = indent + (t.length - t.slice(1).replace(/^\s+/, '').length);
        if (!rest) { p++; arr.push(parseNested(indent, true)); continue; }
        // "- key: val" or "- - x": re-read this line as if the dash were a space.
        const { anchor, body } = takeAnchor(rest);
        if (body && (body === '-' || body.startsWith('- ') || (isMapLine(body) && !/^[\[{"']/.test(body) ) || (isMapLine(body) && /^["']/.test(body)))) {
          const col = restCol + (rest.length - body.length);
          L[p] = { ...ln, text: ' '.repeat(col) + body, indent: col };
          const v = parseBlock(col);
          if (anchor) anchors[anchor] = v;
          arr.push(v);
          continue;
        }
        p++;
        arr.push(parseValueAfter(rest, indent, ln, false));
      }
      return arr;
    }

    function takeAnchor(s) {
      let anchor = null; let body = s;
      for (;;) {
        let m;
        if ((m = /^&(\S+)\s*/.exec(body))) { anchor = m[1]; body = body.slice(m[0].length); continue; }
        if ((m = /^!\S*\s*/.exec(body)) && body[0] === '!') { body = body.slice(m[0].length); continue; }
        break;
      }
      return { anchor, body };
    }

    // Parse what follows "key:" or "- " on the same line (rest); nested block may follow.
    function parseValueAfter(rest, indent, ln, inMap) {
      const { anchor, body } = takeAnchor(rest);
      let v;
      if (!body) v = parseNested(indent, inMap);
      else if (/^[|>]/.test(body)) v = blockScalar(body, indent);
      else v = parseInlineValue(body, indent, ln);
      if (anchor) anchors[anchor] = v;
      return v;
    }

    function parseNested(indent, allowSameIndentSeq) {
      skip();
      if (p >= L.length) return null;
      const ln = L[p];
      const t = ln.text.slice(ln.indent);
      if (ln.indent > indent) return parseBlock(ln.indent);
      if (allowSameIndentSeq && ln.indent === indent && (t === '-' || t.startsWith('- '))) return parseSeq(indent);
      return null;
    }

    function parseInlineValue(body, indent, ln) {
      if (body[0] === '*') {
        const name = body.slice(1).trim();
        if (!(name in anchors)) err(`unknown alias *${name}`, ln);
        return anchors[name];
      }
      if (body[0] === '[' || body[0] === '{') {
        // Gather continuation lines until brackets balance.
        let s = body;
        while (!balanced(s) && p < L.length) { s += ' ' + L[p].text.trim(); p++; }
        if (!balanced(s)) err('unclosed flow collection', ln);
        return parseFlow(s, ln);
      }
      if (body[0] === '"' && !closedQuote(body, '"')) {
        let s = body;
        while (p < L.length && !closedQuote(s, '"')) { s += '\n' + L[p].raw.trim(); p++; }
        return parseScalar(s.replace(/\s*\n\s*/g, ' '));
      }
      if (body[0] === "'" && !closedQuote(body, "'")) {
        let s = body;
        while (p < L.length && !closedQuote(s, "'")) { s += '\n' + L[p].raw.trim(); p++; }
        return parseScalar(s.replace(/\s*\n\s*/g, ' '));
      }
      // Plain multi-line scalar: continuation lines indented deeper than the parent.
      let s = body;
      while (p < L.length && !L[p].blank && L[p].indent > indent && !isMapLine(L[p].text.trim()) && !/^- |^-$/.test(L[p].text.trim())) {
        s += ' ' + L[p].text.trim(); p++;
      }
      return parseScalar(s);
    }

    function closedQuote(s, q) {
      for (let j = 1; j < s.length; j++) {
        if (q === '"' && s[j] === '\\') { j++; continue; }
        if (s[j] === q) { if (q === "'" && s[j + 1] === "'") { j++; continue; } return true; }
      }
      return false;
    }

    function blockScalar(header, indent) {
      const style = header[0];
      const chomp = /-/.test(header) ? 'strip' : /\+/.test(header) ? 'keep' : 'clip';
      const explicit = /\d/.exec(header);
      const lines = [];
      let blockIndent = explicit ? indent + Number(explicit[0]) : -1;
      while (p < L.length) {
        const ln = L[p];
        const raw = ln.raw;
        const ind = raw.search(/\S/);
        if (raw.trim() === '') { lines.push(''); p++; continue; }
        if (blockIndent === -1) { if (ind <= indent) break; blockIndent = ind; }
        if (ind < blockIndent) break;
        lines.push(raw.slice(blockIndent));
        p++;
      }
      // Trailing blank lines handled by chomping.
      let trail = 0; while (lines.length && lines[lines.length - 1] === '') { lines.pop(); trail++; }
      let s;
      if (style === '|') s = lines.join('\n');
      else {
        s = '';
        for (let j = 0; j < lines.length; j++) {
          const l = lines[j];
          if (j === 0) { s = l; continue; }
          const prev = lines[j - 1];
          if (l === '') s += '\n';
          else if (prev === '' || /^\s/.test(l) || /^\s/.test(prev)) s += (prev === '' ? '' : '\n') + l;
          else s += ' ' + l;
        }
      }
      if (chomp === 'clip') s += lines.length ? '\n' : '';
      else if (chomp === 'keep') s += '\n'.repeat(trail + (lines.length ? 1 : 0));
      return s;
    }

    function balanced(s) {
      let d = 0, q = null;
      for (let j = 0; j < s.length; j++) {
        const c = s[j];
        if (q) { if (c === '\\' && q === '"') j++; else if (c === q) q = null; continue; }
        if (c === '"' || c === "'") q = c;
        else if (c === '[' || c === '{') d++;
        else if (c === ']' || c === '}') d--;
      }
      return d === 0 && !q;
    }

    function parseFlow(s, ln) {
      let j = 0;
      const fail = (m) => err('flow: ' + m, ln);
      const sp = () => { while (j < s.length && /\s/.test(s[j])) j++; };
      function val() {
        sp();
        const c = s[j];
        if (c === '[') {
          j++; const a = [];
          for (;;) { sp(); if (s[j] === ']') { j++; return a; } a.push(pairOrVal()); sp(); if (s[j] === ',') { j++; continue; } if (s[j] === ']') { j++; return a; } fail('expected , or ]'); }
        }
        if (c === '{') {
          j++; const o = {};
          for (;;) {
            sp(); if (s[j] === '}') { j++; return o; }
            const k = scalarTok(true); sp();
            let v = null;
            if (s[j] === ':') { j++; v = val(); }
            if (k === '<<' && v && typeof v === 'object') { for (const kk of Object.keys(v)) if (!(kk in o)) o[kk] = v[kk]; }
            else o[k] = v;
            sp(); if (s[j] === ',') { j++; continue; } if (s[j] === '}') { j++; return o; } fail('expected , or }');
          }
        }
        return scalarTok(false);
      }
      function pairOrVal() {
        const save = j;
        if (s[j] !== '[' && s[j] !== '{') {
          const k = scalarTok(true); sp();
          if (s[j] === ':' && /[\s,\]]/.test(s[j + 1] || ' ')) { j++; return { [k]: val() }; }
          j = save;
        }
        return val();
      }
      function scalarTok(isKey) {
        sp();
        const c = s[j];
        if (c === '"' || c === "'") {
          const st = j; j++;
          while (j < s.length) { if (c === '"' && s[j] === '\\') { j += 2; continue; } if (s[j] === c) { if (c === "'" && s[j + 1] === "'") { j += 2; continue; } break; } j++; }
          j++;
          return parseScalar(s.slice(st, j));
        }
        if (c === '*') { const m = /^\*([^\s,\]}]+)/.exec(s.slice(j)); j += m[0].length; if (!(m[1] in anchors)) fail('unknown alias'); return anchors[m[1]]; }
        const st = j;
        while (j < s.length && !/[,\]}]/.test(s[j]) && !(s[j] === ':' && /[\s,\]}]/.test(s[j + 1] || ' '))) j++;
        const raw = s.slice(st, j).trim();
        return isKey ? raw : parseScalar(raw);
      }
      const v = val(); sp();
      if (j < s.length) fail('trailing characters');
      return v;
    }
  }

  function parseScalar(s) {
    s = s.trim().replace(/^!\S+\s+/, '');
    if (s === '' || s === '~' || /^null$/i.test(s)) return null;
    if (s[0] === '"' && s.endsWith('"') && s.length > 1) {
      return s.slice(1, -1).replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|.)/g, (_, e) => {
        const map = { n: '\n', t: '\t', r: '\r', '0': '\0', '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', e: '\x1b', ' ': ' ', N: '\u0085', _: ' ', a: '\x07', v: '\v' };
        if (e[0] === 'x' || e[0] === 'u' || e[0] === 'U') return String.fromCodePoint(parseInt(e.slice(1), 16));
        return e in map ? map[e] : e;
      });
    }
    if (s[0] === "'" && s.endsWith("'") && s.length > 1) return s.slice(1, -1).replace(/''/g, "'");
    if (/^(true|True|TRUE)$/.test(s)) return true;
    if (/^(false|False|FALSE)$/.test(s)) return false;
    if (/^[-+]?(0|[1-9][0-9_]*)$/.test(s)) {
      const v = Number(s.replace(/_/g, ''));
      return Number.isSafeInteger(v) ? v : new RawNum(s.replace(/^\+/, ''));
    }
    if (/^0x[0-9a-fA-F]+$/.test(s)) return parseInt(s, 16);
    if (/^0o[0-7]+$/.test(s)) return parseInt(s.slice(2), 8);
    if (/^[-+]?(\.[0-9]+|[0-9]+(\.[0-9]*)?)([eE][-+]?[0-9]+)?$/.test(s)) return parseFloat(s);
    if (/^[-+]?\.(inf|Inf|INF)$/.test(s)) return s[0] === '-' ? -Infinity : Infinity;
    if (/^\.(nan|NaN|NAN)$/.test(s)) return NaN;
    return s;
  }

  const api = { RawNum, parseCSV, detectDelimiter, parseEnv, parseINI, parseTOML, parseYAML };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ODVParsers = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
