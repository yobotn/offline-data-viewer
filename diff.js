/* Structural diff for the viewer's data model (see app.js: { t, k, v, c, a, p }).
 * Pure functions, no DOM, so it can be tested in Node.
 *
 * diff(a, b) returns a tree of diff nodes:
 *   { kind, a, b, c, p, add, del, chg }
 *   kind: 'eq'  same data
 *         'add' only in B          'del' only in A
 *         'chg' value or type changed (leaf, or containers of a different kind)
 *         'mod' same kind of container with changes inside; c holds the child diffs
 *   add/del/chg count the changes in that subtree.
 *
 * Objects are matched by key, so key order never counts as a change.
 * Arrays and XML child lists are aligned with a longest-common-subsequence on content hashes,
 * so inserting one item reports one addition, not a change to every item after it.
 * XML attributes are matched by name; they appear as pseudo nodes { t: 'attr', k, v, p: element }.
 */
(function (root) {
  'use strict';

  const LCS_LIMIT = 4e6; // cells in the LCS table (~16 MB); above this, items are matched by position
  const CONTAINER = { obj: 1, arr: 1, el: 1, doc: 1 };

  // cyrb53: fast 53-bit string hash; two 32-bit halves so collisions are vanishingly rare.
  function hstr(s) {
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < s.length; i++) {
      const ch = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return '#' + (h2 >>> 0).toString(36) + '.' + (h1 >>> 0).toString(36);
  }

  // 1, 1.0 and 1e0 are the same number; integers too big for a double keep their digits.
  function canonNum(v) {
    const s = String(v);
    if (/^-?\d{16,}$/.test(s)) return s.replace(/^(-?)0+(?=\d)/, '$1');
    const x = Number(s);
    return Number.isFinite(x) ? String(x) : s;
  }

  function leafKey(n) {
    if (n.t === 'num') return 'num:' + canonNum(n.v);
    if (n.t === 'pi') return 'pi:' + n.k + ' ' + n.v;
    return n.t + ':' + String(n.v);
  }

  function makeHasher() {
    const memo = new Map();
    const h = (n) => {
      let r = memo.get(n);
      if (r !== undefined) return r;
      if (!CONTAINER[n.t]) {
        // Short leaves are their own key (exact compare); long ones are hashed. Hashes start with '#',
        // leaf keys always contain ':' before any '#', so the two can never be confused.
        const s = leafKey(n);
        r = s.length <= 64 ? s : hstr(s);
      } else if (n.t === 'obj') {
        r = hstr('{' + n.c.map((c) => JSON.stringify(String(c.k)) + ':' + h(c)).sort().join(',') + '}');
      } else if (n.t === 'arr') {
        r = hstr('[' + n.c.map(h).join(',') + ']');
      } else {
        const attrs = n.a ? n.a.map(([k, v]) => JSON.stringify(k) + '=' + JSON.stringify(v)).sort().join(' ') : '';
        r = hstr(n.t + '<' + (n.k || '') + ' ' + attrs + '>' + n.c.map(h).join(',') + '</>');
      }
      memo.set(n, r);
      return r;
    };
    return h;
  }

  function mk(kind, a, b) {
    return { kind, a: a || null, b: b || null, c: null, p: null, add: kind === 'add' ? 1 : 0, del: kind === 'del' ? 1 : 0, chg: kind === 'chg' ? 1 : 0 };
  }

  function cmp(a, b, h) {
    if (h(a) === h(b)) return mk('eq', a, b);
    if (a.t === b.t && CONTAINER[a.t] && (a.t !== 'el' || a.k === b.k)) {
      const d = mk('mod', a, b);
      d.c = a.t === 'obj' ? byKey(a.c, b.c, h) : a.t === 'el' ? attrs(a, b, h).concat(seq(a.c, b.c, h)) : seq(a.c, b.c, h);
      for (const x of d.c) { x.p = d; d.add += x.add; d.del += x.del; d.chg += x.chg; }
      return d;
    }
    return mk('chg', a, b);
  }

  function byKey(ac, bc, h) {
    const bm = new Map();
    for (const x of bc) bm.set(String(x.k), x);
    const out = [];
    for (const x of ac) {
      const y = bm.get(String(x.k));
      if (y) { out.push(cmp(x, y, h)); bm.delete(String(x.k)); } else out.push(mk('del', x, null));
    }
    for (const y of bm.values()) out.push(mk('add', null, y));
    return out;
  }

  function attrs(a, b, h) {
    const pa = a.a.map(([k, v]) => ({ t: 'attr', k, v, p: a }));
    const pb = b.a.map(([k, v]) => ({ t: 'attr', k, v, p: b }));
    return byKey(pa, pb, h);
  }

  // What an item calls itself: an XML id/name/key attribute, or an object's id-like scalar field.
  const ID_NAME = /^(id|_id|uuid|guid|key|name|sku|code|slug)$|(_id|Id|ID)$/;
  function identity(n) {
    if (n.t === 'el') {
      for (const [k, v] of n.a) if (ID_NAME.test(k.replace(/^.*:/, ''))) return n.k + '@' + k + '=' + v;
      return null;
    }
    if (n.t === 'obj') {
      for (const c of n.c) if (!CONTAINER[c.t] && ID_NAME.test(String(c.k))) return '{' + c.k + '=' + leafKey(c);
    }
    return null;
  }

  function seq(ac, bc, h) {
    const out = [];
    const na = ac.length, nb = bc.length;
    let s = 0;
    while (s < na && s < nb && h(ac[s]) === h(bc[s])) { out.push(mk('eq', ac[s], bc[s])); s++; }
    let ea = na, eb = nb;
    while (ea > s && eb > s && h(ac[ea - 1]) === h(bc[eb - 1])) { ea--; eb--; }

    const A = ac.slice(s, ea), B = bc.slice(s, eb);
    const n = A.length, m = B.length;
    let dels = [], adds = [];
    // A run of removed items next to a run of added ones is usually the same items, edited.
    // Pair them up so the diff shows what changed inside: by identity (id="…", "id": …) when the items
    // have one, otherwise by position. Items whose identity has no partner stay removed / added.
    const flush = () => {
      if (!dels.length || !adds.length) {
        for (const x of dels) out.push(mk('del', x, null));
        for (const y of adds) out.push(mk('add', null, y));
        dels = []; adds = [];
        return;
      }
      const partner = new Array(dels.length).fill(-1);
      const taken = new Array(adds.length).fill(false);
      const byId = new Map();
      adds.forEach((y, j) => { const id = identity(y); if (id != null && !byId.has(id)) byId.set(id, j); });
      dels.forEach((x, i) => {
        const id = identity(x);
        const j = id != null ? byId.get(id) : undefined;
        if (j !== undefined && !taken[j]) { partner[i] = j; taken[j] = true; }
      });
      const freeA = dels.map((x, i) => i).filter((i) => partner[i] < 0 && identity(dels[i]) == null);
      const freeB = adds.map((y, j) => j).filter((j) => !taken[j] && identity(adds[j]) == null);
      for (let k = 0; k < Math.min(freeA.length, freeB.length); k++) { partner[freeA[k]] = freeB[k]; taken[freeB[k]] = true; }

      // Order the result by position in B; an unpaired removal sits after the B item paired before it.
      const items = [];
      let anchor = -0.5;
      dels.forEach((x, i) => {
        if (partner[i] >= 0) { anchor = partner[i]; items.push([anchor, 1, cmp(x, adds[partner[i]], h)]); }
        else items.push([anchor + 0.25, 0, mk('del', x, null)]);
      });
      adds.forEach((y, j) => { if (!taken[j]) items.push([j, 2, mk('add', null, y)]); });
      items.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
      for (const it of items) out.push(it[2]);
      dels = []; adds = [];
    };

    if (n && m && (n + 1) * (m + 1) <= LCS_LIMIT) {
      const ha = A.map(h), hb = B.map(h);
      const W = m + 1;
      const L = new Uint32Array((n + 1) * W); // L[i][j] = LCS length of A[i..] and B[j..]
      for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
          L[i * W + j] = ha[i] === hb[j] ? L[(i + 1) * W + j + 1] + 1 : Math.max(L[(i + 1) * W + j], L[i * W + j + 1]);
        }
      }
      let i = 0, j = 0;
      while (i < n && j < m) {
        if (ha[i] === hb[j]) { flush(); out.push(mk('eq', A[i], B[j])); i++; j++; }
        else if (L[(i + 1) * W + j] >= L[i * W + j + 1]) dels.push(A[i++]);
        else adds.push(B[j++]);
      }
      while (i < n) dels.push(A[i++]);
      while (j < m) adds.push(B[j++]);
      flush();
    } else {
      dels = A; adds = B;
      flush();
    }

    for (let i = ea; i < na; i++) out.push(mk('eq', ac[i], bc[eb + i - ea]));
    return out;
  }

  function diff(a, b) {
    return cmp(a, b, makeHasher());
  }

  const api = { diff, canonNum };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ODVDiff = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
