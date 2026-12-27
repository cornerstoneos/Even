// Even OS parcel table: pure logic (no DOM, no network) so tests run it in Node.
// Per parcel: area, land use, pervious, impervious. The code adds it up and flags what doesn't tie out.
(function (root) {
  const SF = 43560;
  const FIELDS = ['name', 'use', 'acres', 'ex_imp', 'pr_imp', 'pr_perv'];
  const LABELS = { name: 'Parcel', use: 'Land use', acres: 'Area (ac)', ex_imp: 'Existing impervious (sf)', pr_imp: 'Proposed impervious (sf)', pr_perv: 'Proposed pervious (sf)' };
  const num = v => { const s = String(v == null ? '' : v).replace(/[$,\s]/g, ''); return s === '' || isNaN(+s) ? null : +s; };
  const blank = r => FIELDS.every(k => String(r[k] == null ? '' : r[k]).trim() === '');
  // Area is entered to 0.01 ac on most plans, so a parcel ties out within half of that (218 sf).
  const TOL = 0.005 * SF;

  function calc(rows) {
    const issues = [], seen = {};
    const out = rows.filter(r => !blank(r)).map((r, i) => {
      const name = String(r.name || '').trim() || 'Row ' + (i + 1), use = String(r.use || '').trim();
      const acres = num(r.acres), ex = num(r.ex_imp), imp = num(r.pr_imp), typed = num(r.pr_perv);
      const area = acres == null ? null : acres * SF;
      const perv = typed != null ? typed : area != null && imp != null ? area - imp : null;
      const key = name.toLowerCase();
      if (seen[key]) issues.push(name + ' is listed twice'); seen[key] = 1;
      if ([acres, ex, imp, typed].some(v => v != null && v < 0)) issues.push(name + ': a number is negative');
      if (!use) issues.push(name + ': no land use');
      if (area == null) issues.push(name + ': no area');
      else {
        if (imp != null && imp > area + TOL) issues.push(name + ': proposed impervious is more than the parcel');
        if (ex != null && ex > area + TOL) issues.push(name + ': existing impervious is more than the parcel');
        if (typed != null && imp != null && Math.abs(typed + imp - area) > TOL) issues.push(name + ': pervious + impervious is ' + Math.round(typed + imp).toLocaleString('en-US') + ' sf, the parcel is ' + Math.round(area).toLocaleString('en-US') + ' sf');
      }
      if (imp == null) issues.push(name + ': no proposed impervious');
      return { name, use, acres, area, ex, imp, perv, typed: typed != null, pct: area && imp != null ? imp / area * 100 : null };
    });
    const sum = (list, k) => list.length && list.every(r => r[k] != null) ? list.reduce((a, r) => a + r[k], 0) : null;
    const roll = list => { const t = { acres: sum(list, 'acres'), area: sum(list, 'area'), ex: sum(list, 'ex'), imp: sum(list, 'imp'), perv: sum(list, 'perv') }; t.pct = t.area && t.imp != null ? t.imp / t.area * 100 : null; return t; };
    const total = roll(out), uses = [];
    for (const u of [...new Set(out.map(r => r.use || 'No land use'))]) {
      const list = out.filter(r => (r.use || 'No land use') === u), t = roll(list);
      uses.push(Object.assign({ use: u, parcels: list.length, share: total.area && t.area != null ? t.area / total.area * 100 : null }, t));
    }
    // New impervious is the net increase over the whole site; unknown until every parcel has both numbers.
    const newImp = total.imp != null && total.ex != null ? Math.max(0, total.imp - total.ex) : null;
    return { rows: out, total, uses, issues, newImp };
  }

  // What changed since an earlier version, parcel by parcel (matched by name).
  function diff(before, now) {
    const a = before.filter(r => !blank(r)), b = now.filter(r => !blank(r)), k = r => String(r.name || '').trim().toLowerCase(), out = [];
    const same = (x, y, f) => (f === 'name' || f === 'use') ? String(x || '').trim() === String(y || '').trim() : num(x) === num(y);
    for (const r of b) {
      const o = a.find(x => k(x) === k(r));
      if (!o) { out.push({ name: String(r.name || '').trim() || '(no name)', kind: 'added' }); continue; }
      for (const f of FIELDS) if (f !== 'name' && !same(o[f], r[f], f)) out.push({ name: r.name, kind: 'changed', field: LABELS[f], from: o[f] == null || o[f] === '' ? 'blank' : String(o[f]), to: r[f] == null || r[f] === '' ? 'blank' : String(r[f]) });
    }
    for (const o of a) if (!b.some(r => k(r) === k(o))) out.push({ name: String(o.name || '').trim() || '(no name)', kind: 'removed' });
    return out;
  }

  // Plain CSV, saved to and opened from the user's own computer.
  function toCsv(rows) {
    const q = v => { v = String(v == null ? '' : v); if (/^[=+\-@]/.test(v) && num(v) == null) v = "'" + v; return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    return [FIELDS.map(f => LABELS[f])].concat(rows.filter(r => !blank(r)).map(r => FIELDS.map(f => r[f]))).map(l => l.map(q).join(',')).join('\r\n') + '\r\n';
  }
  function fromCsv(text) {
    const lines = []; let row = [], cell = '', inQ = false; text = String(text).replace(/^\uFEFF/, '');
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (inQ) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else inQ = false; } else cell += c; }
      else if (c === '"') inQ = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\n') { row.push(cell); lines.push(row); row = []; cell = ''; }
      else if (c !== '\r') cell += c;
    }
    if (cell !== '' || row.length) { row.push(cell); lines.push(row); }
    const head = (lines.shift() || []).map(h => h.trim().toLowerCase()), at = {};
    FIELDS.forEach(f => { at[f] = head.indexOf(LABELS[f].toLowerCase()); });
    if (at.name < 0 || at.acres < 0) return null;
    return lines.map(l => { const r = {}; FIELDS.forEach(f => { r[f] = at[f] < 0 ? '' : String(l[at[f]] == null ? '' : l[at[f]]).trim().replace(/^'(?=[=+\-@])/, ''); }); return r; }).filter(r => !blank(r));
  }

  const api = { SF, FIELDS, LABELS, num, blank, calc, diff, toCsv, fromCsv };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.SiteParcels = api;
})(this);
