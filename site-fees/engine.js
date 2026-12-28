// Even OS site fee stack: pure logic (no DOM, no network) so tests run it in Node.
// AI reads, code calculates: every amount here comes from a rule read from its source document
// (data/site_fees/rules.json). Anything the code cannot price for sure is shown as "pick", "needs input"
// or "see source", never guessed. Planning estimates for PE review, not sealed or signed.
(function (root) {
  const COUNTIES = { broward: 'Broward', 'miami-dade': 'Miami-Dade', 'palm-beach': 'Palm Beach' };
  const INPUTS = {
    units: 'Units (dwelling units)', bldg_sqft: 'Building sq ft', site_acres: 'Site acres', disturbed_acres: 'Disturbed acres',
    new_impervious_sqft: 'New impervious sq ft', site_work_cost: 'Site work cost ($)', utility_cost: 'Water/sewer facilities cost ($)',
    construction_cost: 'Construction / development cost ($)', daily_trips: 'Daily trips', wetland_acres: 'Wetland works acres',
    boat_slips: 'New boat slips', gpd: 'Gallons per day', ercs: 'ERCs / ERUs', linear_ft: 'Linear feet (ROW work)', count: 'Count',
    row_civil_cost: 'Paving, sidewalk, drainage in the right-of-way ($)', row_utility_cost: 'Water/sewer in the right-of-way ($)',
  };
  const num = v => (v === '' || v == null || isNaN(+v)) ? null : +v;
  const round2 = n => Math.round(n * 100) / 100;
  const money = n => '$' + round2(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmt = n => (+n).toLocaleString('en-US', { maximumFractionDigits: 4 });

  // ---- which rules are in play for this site ----
  function inScope(rule, site) {
    const s = rule.scope || {};
    if (s.kind === 'region') return true;
    if (s.kind === 'state') return s.name === 'state_road' ? !!site.stateRoad : true;
    if (s.county !== site.county) return false;
    if (s.kind === 'county') return true;
    if (s.kind === 'uninc') return !site.city;
    if (s.kind === 'city') return site.city === s.name;
    if (s.kind === 'utility') return (site.utilities || []).includes(s.name);
    return false;
  }
  function citiesFor(rules, county) {
    return [...new Set(rules.filter(r => r.scope.county === county && r.scope.kind === 'city').map(r => r.scope.name))].sort();
  }
  function utilitiesFor(rules, county) {
    return [...new Set(rules.filter(r => r.scope.county === county && r.scope.kind === 'utility').map(r => r.scope.name))].sort();
  }

  // ---- which project number a rule is charged on ----
  function qtyKey(rule) {
    if (rule.input) return rule.input;
    const t = (rule.trigger + ' ' + rule.fee_name).toLowerCase(), m = rule.method;
    if (m === 'per_acre' || m === 'base_plus_per_acre') return 'site_acres';
    if (m === 'per_1000_sqft' || m === 'base_plus_per_1000_sqft') return /paving|parking|pavement/.test(t) ? 'new_impervious_sqft' : 'bldg_sqft';
    if (m === 'per_sqft') return /impervious/.test(t) ? 'new_impervious_sqft' : 'bldg_sqft';
    if (m === 'percent' || m === 'base_plus_percent') return /utility facilit|water\/sewer|facilities|developer-built water/.test(t) ? 'utility_cost' : /development cost/.test(t) ? 'construction_cost' : 'site_work_cost';
    if (m === 'graduated_percent') return 'site_work_cost';
    if (m === 'base_plus_per_1000') return 'construction_cost';
    if (m === 'per_erc') return 'ercs';
    if (m === 'per_gpd') return 'gpd';
    if (m === 'base_plus_per_100lf') return 'linear_ft';
    if (m === 'per_unit' || m === 'base_plus_per_unit' || m === 'per_unit_lookup') return /\bunits?\b|dwelling|home unit|\blots?\b|building sites?/.test(t) ? 'units' : 'count';
    return null;
  }

  // ---- tiers: pick the row the project falls in (only when every needed number is known) ----
  const TIER_KEYS = {
    max_acres_excl: ['site_acres', '<'], max_acres_incl: ['site_acres', '<='], max_acres: ['site_acres', '<='], max_drain_acres_incl: ['site_acres', '<='],
    max_vtpd: ['daily_trips', '<='], max_adt: ['daily_trips', '<='], max_adt_excl: ['daily_trips', '<'],
    max_sqft: ['bldg_sqft', '<='], max_sqft_incl: ['bldg_sqft', '<='], max_units: ['units', '<='],
    max_value: ['site_work_cost', '<='], max_cost: ['site_work_cost', '<='], max_cost_incl: ['site_work_cost', '<='],
    max_wetland_acres_excl: ['wetland_acres', '<'], max_slips_excl: ['boat_slips', '<'], max_ft_incl: ['linear_ft', '<='],
    wetland_works_acres: ['wetland_acres', '=='],
  };
  function autoTier(rule, p) {
    const tiers = rule.tiers || [];
    const constrained = tiers.some(t => Object.keys(t).some(k => TIER_KEYS[k]));
    if (!constrained) return { index: null, missing: [] };
    const missing = new Set();
    for (let i = 0; i < tiers.length; i++) {
      const t = tiers[i]; let ok = true;
      for (const k of Object.keys(t)) {
        if (!TIER_KEYS[k]) continue;
        const [inp, op] = TIER_KEYS[k], v = num(p[inp]);
        if (v == null) { missing.add(inp); ok = false; continue; }
        if (op === '<' ? !(v < t[k]) : op === '<=' ? !(v <= t[k]) : !(v === t[k])) ok = false;
      }
      if (ok && !missing.size) return { index: i, missing: [] };
    }
    return { index: null, missing: [...missing] };
  }
  const LABEL_KEYS = ['label', 'use', 'group', 'description', 'res', 'meter', 'pipe', 'service', 'size', 'zone', 'cat', 'luc', 'unit', 'bedrooms', 'paving_width', 'drive', 'connection'];
  function rowLabel(t) {
    const parts = LABEL_KEYS.filter(k => t[k] != null && t[k] !== '').map(k => (k === 'bedrooms' ? t[k] + ' bed' : String(t[k])));
    const lim = Object.keys(t).filter(k => TIER_KEYS[k]).map(k => k.replace(/_/g, ' ') + ' ' + fmt(t[k]));
    return [...parts, ...lim].join(' · ') || 'row';
  }
  // Numeric columns a lookup row offers (e.g. water_in / sewer_out / total).
  function rowColumns(t) {
    return Object.keys(t).filter(k => typeof t[k] === 'number' && !TIER_KEYS[k] && !['bedrooms', 'cat', 'luc'].includes(k));
  }
  function defaultColumn(t) {
    const cols = rowColumns(t);
    for (const c of ['total', 'combined', 'fee']) if (cols.includes(c)) return c;
    return cols[0] || null;
  }

  // safe evaluation of component inputs like "ceil(site_acres/10)"
  function evalInput(expr, p) {
    let missing = null;
    const src = String(expr).replace(/[a-z_]+/g, w => {
      if (w === 'ceil') return 'Math.ceil';
      const v = num(p[w]); if (v == null) missing = w; return v == null ? '0' : String(v);
    });
    if (!/^[\d.+\-*/() Mathceil]*$/.test(src)) return { value: null, missing: expr };
    if (missing) return { value: null, missing };
    return { value: Function('return (' + src + ')')(), missing: null };
  }

  function clampMinMax(rule, amt, parts) {
    const mn = num(rule.min), mx = num(rule.max);
    if (mn != null && amt < mn) { parts.push('minimum ' + money(mn)); amt = mn; }
    if (mx != null && amt > mx) { parts.push('capped at ' + money(mx)); amt = mx; }
    return amt;
  }

  // ---- price one rule. choice = {tier, col, qty} the PM picked or typed ----
  function priceRule(rule, p, choice) {
    const c = choice || {}, m = rule.method, rate = num(rule.rate), base = num(rule.min);
    const key = qtyKey(rule);
    const q = num(c.qty) != null ? num(c.qty) : key ? num(p[key]) : null;
    const res = (amount, formula, extra) => Object.assign({ amount: amount == null ? null : round2(amount), formula, qtyKey: key, qty: q, status: amount == null ? 'needs-input' : 'calc' }, extra || {});
    const need = k => res(null, 'Needs ' + (INPUTS[k] || k), { needs: [k] });
    if (m === 'flat') return res(rate, money(rate) + ' flat');
    if (m === 'per_unit' || m === 'per_acre' || m === 'per_erc' || m === 'per_gpd' || m === 'per_sqft') {
      if (q == null) return need(key);
      const parts = [money(rate) + ' x ' + fmt(q)];
      return res(clampMinMax(rule, rate * q, parts), parts.join(', '));
    }
    if (m === 'per_1000_sqft') {
      if (q == null) return need(key);
      const n = Math.ceil(q / 1000), parts = [money(rate) + ' x ' + n + ' (per 1,000 sq ft or fraction)'];
      return res(clampMinMax(rule, rate * n, parts), parts.join(', '));
    }
    if (m === 'base_plus_per_acre' || m === 'base_plus_per_unit') {
      if (q == null) return need(key);
      return res(base + rate * q, money(base) + ' + ' + money(rate) + ' x ' + fmt(q));
    }
    if (m === 'base_plus_per_1000_sqft') {
      if (q == null) return need(key);
      const n = Math.ceil(q / 1000);
      return res(base + rate * n, money(base) + ' + ' + money(rate) + ' x ' + n + ' (per 1,000 sq ft)');
    }
    if (m === 'percent') {
      if (q == null) return need(key);
      const parts = [fmt(rate) + '% of ' + money(q)];
      return res(clampMinMax(rule, rate / 100 * q, parts), parts.join(', '));
    }
    if (m === 'base_plus_percent') {
      if (q == null) return need(key);
      return res(base + rate / 100 * q, money(base) + ' + ' + fmt(rate) + '% of ' + money(q));
    }
    if (m === 'base_plus_per_1000') {
      if (q == null) return need(key);
      const n = Math.ceil(q / 1000), parts = [money(rate) + ' x ' + n + ' (per $1,000)'];
      return res(clampMinMax(rule, rate * n, parts), parts.join(', '));
    }
    if (m === 'base_plus_per_100lf') {
      if (q == null) return need(key);
      const extra = q > 100 ? Math.ceil((q - 100) / 100) : 0;
      return res(base + rate * extra, money(base) + ' first 100 LF' + (extra ? ' + ' + money(rate) + ' x ' + extra + ' (each added 100 LF or fraction)' : ''));
    }
    if (m === 'sum_with_min') {
      let sum = 0; const parts = [];
      for (const comp of rule.tiers || []) {
        const e = evalInput(comp.input, Object.assign({}, p));
        if (e.value == null) return need(e.missing);
        sum += comp.rate * e.value; parts.push(money(comp.rate) + ' x ' + fmt(e.value) + ' (' + comp.component + ')');
      }
      return res(clampMinMax(rule, sum, parts), parts.join(' + '));
    }
    if (m === 'graduated_percent') {
      if (q == null) return need(key);
      let amt = 0, lo = 0; const parts = [];
      for (const t of rule.tiers || []) {
        const hi = t.upto == null ? Infinity : t.upto, slice = Math.max(0, Math.min(q, hi) - lo);
        if (slice > 0) { amt += t.pct / 100 * slice; parts.push(fmt(t.pct) + '% of ' + money(slice)); }
        lo = hi; if (q <= hi) break;
      }
      return res(clampMinMax(rule, amt, parts), parts.join(' + '));
    }
    // Flat steps, some with a rate on the part above a line: {upto, base, rate, per, over}.
    if (m === 'stepped') {
      if (q == null) return need(key);
      const t = (rule.tiers || []).find(x => x.upto == null || q <= x.upto), extra = t.rate ? q - (t.over || 0) : 0;
      return res(t.base + (t.rate ? t.rate * extra / (t.per || 1) : 0), money(t.base) + (t.rate ? ' + ' + money(t.rate) + (t.per > 1 ? ' per ' + fmt(t.per) : '') + ' x ' + fmt(extra) + (t.over ? ' over ' + fmt(t.over) : '') : ''));
    }
    if (m === 'percent_of_fee') return res(null, fmt(rate) + '% of another fee', { status: 'derived' });
    if (m === 'table_lookup' || ((m === 'tiered' || m === 'per_unit_lookup') && !(rule.tiers || []).length))
      return res(null, 'Rate table in the source document: open it and enter the amount', { status: 'see-source' });
    if (m === 'tiered' || m === 'per_unit_lookup') {
      const tiers = rule.tiers;
      let idx = c.tier != null && c.tier !== '' ? +c.tier : null, how = 'picked';
      if (idx == null && m === 'tiered') { const a = autoTier(rule, p); idx = a.index; how = 'from your numbers'; if (idx == null && a.missing.length) return res(null, 'Pick the row, or enter ' + a.missing.map(k => INPUTS[k] || k).join(', '), { status: 'pick', needs: a.missing }); }
      if (idx == null || !tiers[idx]) return res(null, 'Pick the row that fits this project', { status: 'pick' });
      const t = tiers[idx], label = rowLabel(t) === 'row' ? (idx ? 'above the rows before it' : 'row 1') : rowLabel(t);
      const extras = Object.keys(t).filter(k => /^(plus_|per_|each_additional|additive|over$|base$|max_fee|min$|deposit)/.test(k) && typeof t[k] === 'number');
      let amt = null, f = '';
      if (m === 'per_unit_lookup' || (t.fee == null && t.pct == null)) {
        if (rule.pick_col && !rowColumns(t).includes(c.col)) return res(null, label + ': ' + rule.pick_col, { status: 'pick', tier: idx });
        const col = c.col || defaultColumn(t);
        if (col == null || t[col] == null) return res(null, 'Row "' + label + '" has no amount to use: see source', { status: 'see-source', tier: idx });
        const perQty = m === 'per_unit_lookup' || /^per_/.test(col);
        const qq = perQty ? (q == null ? null : q) : 1;
        if (qq == null) return Object.assign(need(key), { tier: idx, col });
        amt = t[col] * qq; f = label + ': ' + col.replace(/_/g, ' ') + ' ' + money(t[col]) + (perQty ? ' x ' + fmt(qq) : '');
        return res(amt, f, { tier: idx, col, how, partial: extras.filter(k => k !== col).length > 0, extras: extras.filter(k => k !== col).map(k => k.replace(/_/g, ' ') + ' ' + fmt(t[k])) });
      }
      if (t.pct != null) {
        const cost = num(p.site_work_cost); if (cost == null) return Object.assign(need('site_work_cost'), { tier: idx });
        amt = t.pct / 100 * cost; f = label + ': ' + fmt(t.pct) + '% of ' + money(cost);
      } else { amt = t.fee; f = label + ': ' + money(t.fee); }
      return res(amt, f, { tier: idx, how, partial: extras.length > 0, extras: extras.map(k => k.replace(/_/g, ' ') + ' ' + fmt(t[k])) });
    }
    return res(null, 'Method "' + m + '" not priced yet: see source', { status: 'see-source' });
  }

  // fees charged as a % of other fees in the stack
  const OF = { 'MDC-RER-SURCHARGE': { re: /^MDC-RER-(?!SURCHARGE)/, onlyIncluded: true }, 'SFWMD-ERP-MAJMOD': { re: /^SFWMD-ERP-IND$/, onlyIncluded: false } };

  // ---- default "applies" suggestion from the starter answers ----
  function suggest(rule, f) {
    // Rules that say when they apply ("when": project answers that must be yes or above zero; [] = never on its own).
    if (Array.isArray(rule.when)) return rule.when.length > 0 && (!rule.types || !f.type || rule.types.includes(f.type)) && rule.when.every(k => f[k] === true || num(f[k]) > 0);
    const t = (rule.fee_name + ' ' + rule.trigger).toLowerCase();
    const res = /\bresidential\b/.test(t) && !/non-?residential|commercial|mixed/.test(t);
    const nonres = /non-?residential|commercial/.test(t) && !/\bresidential\b(?! .*non)/.test(t.replace(/non-?residential/g, ''));
    if (f.type === 'residential' && nonres && !res) return false;
    if (f.type === 'nonresidential' && res && !nonres) return false;
    if (rule.scope.name === 'state_road') return /connection|driveway/.test(t) ? !!f.stateRoad : false;
    if (/\bimpact fee|impact fees\b/.test(t)) return !!f.newBuilding;
    if (/capacity|connection charge|connection fee|capital expansion|\bcef\b|reserve capacity/.test(t) && !/recertif|letter/.test(t)) return !!f.newBuilding && !!f.connects;
    if (/\bplat\b/.test(t) && !/bond|minor|revis|amend/.test(t)) return !!f.plat;
    if (/site plan/.test(t) && !/minor|amend|revis|modif|resubmit|extension/.test(t) && !/(?<!not )requiring a (zoning )?public hearing/.test(t)) return !!f.sitePlan;
    if (rule.id === 'SFWMD-ERP-IND') return !!f.sitePlan;
    if (/npdes|construction generic permit|\bcgp\b/.test(t)) return num(f.disturbed_acres) != null && num(f.disturbed_acres) >= 1;
    if (/engineering permit|land development permit|\bldp\b/.test(t) && !/minor|revis/.test(t)) return !!f.sitePlan;
    return false;
  }

  // ---- the whole stack ----
  // state = {site:{county, city, utilities[], stateRoad}, project:{...numbers, type, newBuilding, connects, plat, sitePlan}, picks:{[ruleId]:{on, tier, col, qty, manual}}}
  function buildStack(rules, state) {
    const p = state.project || {}, picks = state.picks || {};
    const lines = rules.filter(r => inScope(r, state.site || {})).map(rule => {
      const pk = picks[rule.id] || {};
      const on = pk.on != null ? !!pk.on : suggest(rule, Object.assign({}, p, state.site));
      let pr = priceRule(rule, p, pk);
      if (pr.amount == null && num(pk.manual) != null) pr = Object.assign({}, pr, { amount: round2(num(pk.manual)), formula: 'Entered by you: ' + money(num(pk.manual)) + ' (' + pr.formula + ')', status: 'manual' });
      return { rule, on, suggested: pk.on == null, price: pr, verify: rule.status === 'verify' };
    });
    for (const l of lines) {
      const o = OF[l.rule.id] || (l.rule.of && { re: new RegExp('^(' + l.rule.of.join('|') + ')$'), onlyIncluded: true }); if (!o || l.price.status !== 'derived') continue;
      let src = lines.filter(x => o.re.test(x.rule.id) && x.price.amount != null && (!o.onlyIncluded || x.on));
      if (!o.onlyIncluded && !src.length) { const r = rules.find(x => o.re.test(x.id)); if (r) { const pr = priceRule(r, p, picks[r.id]); if (pr.amount != null) src = [{ rule: r, price: pr }]; } }
      const baseAmt = src.reduce((a, x) => a + x.price.amount, 0);
      const parts = [fmt(l.rule.rate) + '% of ' + money(baseAmt) + ' (' + src.map(x => l.rule.of ? x.rule.fee_name : x.rule.id).join(', ') + ')'];
      l.price = src.length ? { amount: round2(clampMinMax(l.rule, l.rule.rate / 100 * baseAmt, parts)), formula: parts.join(', '), status: 'calc' }
        : { amount: null, formula: fmt(l.rule.rate) + '% of fees not priced yet', status: 'needs-input' };
    }
    const inc = lines.filter(l => l.on);
    const priced = inc.filter(l => l.price.amount != null);
    return {
      lines,
      total: round2(priced.reduce((a, l) => a + l.price.amount, 0)),
      counts: { included: inc.length, priced: priced.length, open: inc.length - priced.length, verify: inc.filter(l => l.verify).length, partial: inc.filter(l => l.price.partial).length },
    };
  }

  const api = { COUNTIES, INPUTS, inScope, citiesFor, utilitiesFor, qtyKey, autoTier, rowLabel, rowColumns, defaultColumn, priceRule, suggest, buildStack, money, round2 };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.SiteFees = api;
})(this);
