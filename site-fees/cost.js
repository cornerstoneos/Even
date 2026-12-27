// Even OS construction cost estimate: pure logic (no DOM, no network) so tests run it in Node.
// Quantity x unit price. Prices come from FDOT's published averages; anything the engineer types wins.
// Where local and statewide prices are far apart, or there is no price, the line stays open: never guessed.
(function (root) {
  const STAGES = { concept: { label: 'Concept', pct: 25 }, siteplan: { label: 'Site plan', pct: 15 }, final: { label: 'Final plans', pct: 10 } };
  const num = v => { const s = String(v == null ? '' : v).replace(/[$,\s]/g, ''); return s === '' || isNaN(+s) ? null : +s; };
  const round2 = n => Math.round((n + Number.EPSILON) * 100) / 100;

  // A quantity can be a number or simple math: "1,200*1.5*110/2000". Digits and + - * / ( ) only; no eval.
  function qty(text) {
    const s = String(text == null ? '' : text).replace(/[,\s]/g, ''); if (s === '') return null;
    let i = 0;
    const atom = () => {
      if (s[i] === '(') { i++; const v = sum(); if (s[i++] !== ')') throw 0; return v; }
      if (s[i] === '-') { i++; return -atom(); }
      const m = /^(\d+\.?\d*|\.\d+)/.exec(s.slice(i)); if (!m) throw 0; i += m[0].length; return +m[0];
    };
    const prod = () => { let v = atom(); while (s[i] === '*' || s[i] === '/') { const o = s[i++], w = atom(); v = o === '*' ? v * w : v / w; } return v; };
    const sum = () => { let v = prod(); while (s[i] === '+' || s[i] === '-') { const o = s[i++], w = prod(); v = o === '+' ? v + w : v - w; } return v; };
    try { const v = sum(); return i === s.length && isFinite(v) && v >= 0 ? v : null; } catch (e) { return null; }
  }

  // sel = {price: typed, use: 'area' | 'state'}
  function priceOf(item, area, sel) {
    const s = sel || {}, typed = num(s.price), p = item.prices && item.prices[area];
    if (typed != null && typed >= 0) return { price: typed, from: 'yours' };
    if (!p) return { price: null, from: 'type' };
    const use = (s.use === 'area' && p.area) || s.use === 'state' ? s.use : p.use;
    if (use === 'pick') return { price: null, from: 'pick' };
    return { price: p[use].price, from: use, contracts: p[use].contracts };
  }

  // lines = [{id, qty, price, use}] or the firm's own [{custom:true, group, name, unit, qty, price}]
  function estimate(lines, items, county, areas, set) {
    set = set || {}; const area = areas[county], byId = Object.fromEntries(items.map(i => [i.id, i]));
    const rows = (lines || []).map(l => {
      const it = l.custom ? { id: null, group: l.group || 'Other', name: String(l.name || '').trim() || 'Your item', unit: l.unit || '', prices: null } : byId[l.id];
      if (!it) return null;
      const q = qty(l.qty), p = priceOf(it, area, l);
      return { line: l, item: it, group: it.group, qty: q, badQty: q == null && String(l.qty || '').trim() !== '', price: p.price, from: p.from, contracts: p.contracts, amount: q != null && p.price != null ? round2(q * p.price) : null };
    }).filter(Boolean);
    const open = rows.filter(r => r.amount == null), add = k => rows.filter(k).reduce((a, r) => a + (r.amount || 0), 0);
    const sub = round2(add(() => true)), pct = k => num(set[k]);
    const stage = STAGES[set.stage] ? set.stage : 'concept', cont = pct('contingency') != null ? pct('contingency') : STAGES[stage].pct;
    const mobPct = pct('mobilization'), bondPct = pct('bond');
    const mob = round2(sub * (mobPct || 0) / 100), contingency = round2((sub + mob) * cont / 100), total = round2(sub + mob + contingency);
    const groups = []; rows.forEach(r => { let g = groups.find(x => x.name === r.group); if (!g) groups.push(g = { name: r.group, rows: [], total: 0 }); g.rows.push(r); g.total = round2(g.total + (r.amount || 0)); });
    return { rows, groups, open, sub, mobPct, mob, stage, contPct: cont, contPctYours: pct('contingency') != null, contingency, total,
      bondPct, bond: bondPct == null ? null : round2(total * bondPct / 100),
      utility: rows.length && !open.length ? round2(add(r => r.group === 'Water' || r.group === 'Sewer')) : null, complete: rows.length > 0 && !open.length };
  }

  // What moved since an earlier version: by item, with the dollar change.
  function diff(before, now) {
    const key = r => (r.item.id || 'x:' + r.group + ':' + r.item.name).toLowerCase(), out = [];
    const a = before.rows.slice();
    for (const r of now.rows) {
      const i = a.findIndex(x => key(x) === key(r)), o = i < 0 ? null : a.splice(i, 1)[0];
      if (!o) out.push({ name: r.item.name, kind: 'added', delta: r.amount });
      else if (o.qty !== r.qty || o.price !== r.price) out.push({ name: r.item.name, kind: 'changed', qty: o.qty !== r.qty ? [o.qty, r.qty] : null, price: o.price !== r.price ? [o.price, r.price] : null, delta: o.amount != null && r.amount != null ? round2(r.amount - o.amount) : null });
    }
    a.forEach(o => out.push({ name: o.item.name, kind: 'removed', delta: o.amount == null ? null : -o.amount }));
    return { lines: out, total: round2(now.total - before.total) };
  }

  const api = { STAGES, num, round2, qty, priceOf, estimate, diff };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.SiteCost = api;
})(this);
