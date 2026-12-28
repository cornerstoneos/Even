// Even OS: construction cost and fee proposal tabs, and saving a project to the user's own computer.
// Runs after the page script (uses its $, esc, E, P, fill, render, parcels, picks). Nothing here is sent or stored.
const C = window.SiteCost, FP = window.SiteProposal;
let UNIT = null, costLines = [], costSet = { stage: 'concept', contingency: '', mobilization: '', bond: '' }, costBefore = null, prop = FP.starter(), nextKey = 1;
const usd = v => v == null ? '-' : E.money(v), usd0 = v => '$' + Math.round(v).toLocaleString('en-US'), qn = v => v == null ? '-' : v.toLocaleString('en-US', { maximumFractionDigits: 2 });
const UNITS = { LF: 'LF', SY: 'SY', CY: 'CY', TN: 'ton', EA: 'each', AC: 'acre', SF: 'SF', DA: 'day', LS: 'lump sum' };
const USUAL = ['F0110-1-1', 'F0104-10-3', 'F0104-18', 'F0120-1', 'F0120-2-2', 'F0160-4', 'F0285706', 'F0334-1-12', 'F0520-2-4', 'F0522-1', 'F0425-1521', 'F0430175118', 'F0443-70-4', 'F1050-31208', 'O-fire-hydrant-assembly', 'F1050-31208-S', 'O-sanitary-manhole', 'F0711-11121', 'F0570-1-2'];

// ---- tabs ----
function openTab(t) {
  document.querySelectorAll('[data-tab]').forEach(x => { x.hidden = x.dataset.tab !== t; });
  document.querySelectorAll('[data-go]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.go === t)));
  document.body.dataset.now = t; window.scrollTo(0, 0);
}
document.addEventListener('click', e => { const b = e.target.closest('[data-go]'); if (b) openTab(b.dataset.go); });

// ---- construction cost ----
const costNow = () => C.estimate(costLines, UNIT.items, $('county').value, UNIT.areas, costSet);
const AREA_NAME = { '12': 'Broward and Palm Beach', '13': 'Miami-Dade' };
function sourceText(r) {
  const area = UNIT.areas[$('county').value], p = r.item.prices && r.item.prices[area], n = x => x.contracts + (x.contracts === 1 ? ' contract' : ' contracts');
  if (r.from === 'yours') return 'Your price' + (p ? '. FDOT ' + (p.area ? 'local ' + usd(p.area.price) + ', ' : '') + 'statewide ' + usd(p.state.price) : '');
  if (!p) return r.item.ref ? 'No FDOT price for this. Type yours, or use the one contract below.' : 'No FDOT price for this. Type yours.';
  if (r.from === 'pick') return 'Local and statewide are far apart. Pick one or type yours.';
  return r.from === 'area' ? `FDOT, ${AREA_NAME[area]}, ${n(p.area)}` : `FDOT statewide, ${n(p.state)}${p.area ? '. Local: ' + usd(p.area.price) + ', ' + n(p.area) : ''}`;
}
function drawCost() {   // full redraw: when lines are added, removed or opened
  if (!UNIT) return;
  const r = costNow();
  $('cpick').innerHTML = '<option value="">Add an item...</option>' + [...new Set(UNIT.items.map(i => i.group))].map(g => `<optgroup label="${esc(g)}">${UNIT.items.filter(i => i.group === g).map(i => `<option value="${esc(i.id)}">${esc(i.name)} (${esc(UNITS[i.unit] || i.unit)})</option>`).join('')}</optgroup>`).join('') + '<option value="__own">Your own item...</option>';
  $('clines').innerHTML = r.groups.map(g => `<div class="card agency"><div class="ghead"><span class="nm">${esc(g.name)}</span><b data-gt="${esc(g.name)}"></b></div>${g.rows.map(costRow).join('')}</div>`).join('') || '<div class="card muted">No items yet. Add them one at a time, or start with the usual ones and delete what you don\'t need.</div>';
  for (const k of ['stage', 'contingency', 'mobilization', 'bond']) $('c_' + k).value = costSet[k];
  updateCost();
}
function costRow(r) {
  const l = r.line, k = l.key, area = UNIT.areas[$('county').value], p = r.item.prices && r.item.prices[area];
  const name = l.custom ? `<input data-c="${k}" data-f="name" value="${esc(l.name)}" placeholder="Item name" aria-label="Item name">` : `<div class="nm">${esc(r.item.name)}</div>`;
  const sel = p && p.use === 'pick' ? `<select data-c="${k}" data-f="use" aria-label="Which price"><option value="">Pick a price</option><option value="area"${l.use === 'area' ? ' selected' : ''}>Local ${usd(p.area.price)} (${p.area.contracts} contracts)</option><option value="state"${l.use === 'state' ? ' selected' : ''}>Statewide ${usd(p.state.price)} (${p.state.contracts} contracts)</option></select>` : '';
  const rf = r.item.ref, ref = rf ? `<div class="src"><button class="b" type="button" data-ref="${k}">Use ${usd(rf.price)}</button> One contract: ${esc(rf.what)}. <a href="${esc(rf.url)}" target="_blank" rel="noopener">${esc(rf.where)}</a>, PDF page ${esc(rf.page)}</div>` : '';
  return `<div class="cl"><div>${name}<div class="src" data-cs="${k}"></div>${sel}${ref}</div>
    <label>Quantity<span class="u"><input data-c="${k}" data-f="qty" value="${esc(l.qty)}" inputmode="text" autocomplete="off">${l.custom ? `<input data-c="${k}" data-f="unit" value="${esc(l.unit)}" placeholder="unit" aria-label="Unit" style="width:64px">` : `<i>${esc(UNITS[r.item.unit] || r.item.unit)}</i>`}</span></label>
    <label>Unit price<input data-c="${k}" data-f="price" data-cp="${k}" value="${esc(l.price)}" inputmode="decimal" autocomplete="off"></label>
    <div class="amt" data-ca="${k}"></div><button class="b x" type="button" data-cx="${k}" aria-label="Remove ${esc(r.item.name)}">&times;</button></div>`;
}
function updateCost() {   // numbers only, so typing never loses focus
  if (!UNIT) return;
  const r = costNow();
  r.rows.forEach(x => {
    const k = x.line.key, a = document.querySelector(`[data-ca="${k}"]`); if (!a) return;
    a.textContent = x.amount != null ? usd(x.amount) : x.badQty ? 'Check the quantity' : x.qty == null ? 'Needs a quantity' : 'Needs a price'; a.classList.toggle('open', x.amount == null);
    document.querySelector(`[data-cs="${k}"]`).textContent = sourceText(x) + (/[*+/()]/.test(x.line.qty || '') && x.qty != null ? ' · quantity ' + qn(x.qty) : '');
    document.querySelector(`[data-cp="${k}"]`).placeholder = x.from === 'yours' || x.price == null ? '' : x.price.toLocaleString('en-US', { minimumFractionDigits: 2 });
  });
  r.groups.forEach(g => { const h = [...document.querySelectorAll('[data-gt]')].find(x => x.dataset.gt === g.name); if (h) h.textContent = usd(g.total); });
  $('c_contingency').placeholder = C.STAGES[r.stage].pct;
  $('ctotal').textContent = usd(r.total);
  $('copen').innerHTML = r.open.length ? `<b style="color:var(--gold)">${r.open.length} ${r.open.length === 1 ? 'line needs' : 'lines need'} a number.</b> The total leaves ${r.open.length === 1 ? 'it' : 'them'} out.` : '';
  const row = (a, b, c) => `<tr${c ? ' class="t"' : ''}><td>${esc(a)}</td><td class="n">${esc(b)}</td></tr>`;
  $('csum').innerHTML = r.rows.length ? `<table class="pt">${r.groups.map(g => row(g.name, usd(g.total))).join('')}${row('Subtotal', usd(r.sub))}${row('Mobilization, ' + (r.mobPct || 0) + '%', usd(r.mob))}${row(`Contingency, ${r.contPct}% (${C.STAGES[r.stage].label.toLowerCase()})`, usd(r.contingency))}${row('Opinion of probable cost', usd(r.total), 1)}${r.bond != null ? row('Bond amount at ' + r.bondPct + '%', usd(r.bond)) : ''}</table>` : '';
  $('cprint').innerHTML = r.rows.length ? `<table class="pt"><tr><th>Item</th><th class="n">Quantity</th><th>Unit</th><th class="n">Unit price</th><th class="n">Amount</th><th>Price from</th></tr>${r.rows.map(x => `<tr><td>${esc(x.item.name)}</td><td class="n">${qn(x.qty)}</td><td>${esc(UNITS[x.item.unit] || x.item.unit)}</td><td class="n">${usd(x.price)}</td><td class="n">${x.amount == null ? 'open' : usd(x.amount)}</td><td>${x.from === 'yours' ? 'Engineer' : x.from === 'area' ? 'FDOT local' : x.from === 'state' ? 'FDOT statewide' : 'open'}</td></tr>`).join('')}</table>` : '';
  if (costBefore) {
    const b = C.estimate(costBefore.lines, UNIT.items, costBefore.county, UNIT.areas, costBefore.set), d = C.diff(b, r), s = v => v == null ? '' : ' (' + (v < 0 ? '-' : '+') + usd(Math.abs(v)) + ')', ch = (w, z, f) => z ? `, ${w} ${f(z[0])} → ${f(z[1])}` : '';
    $('cdiff').innerHTML = `<div class="card"><b>Since ${esc(costBefore.file)}: ${usd(b.total)} → ${usd(r.total)}${s(d.total)}</b>${d.lines.map(x => `<div>${esc(x.name)}${x.kind === 'changed' ? ch('quantity', x.qty, qn) + ch('price', x.price, usd) : ' ' + x.kind}${s(x.delta)}</div>`).join('') || '<div class="muted">No items changed.</div>'}</div>`;
  } else $('cdiff').innerHTML = '';
  // Every line priced: the work itself (before contingency) feeds the percent-of-cost agency fees.
  fill('site_work_cost', r.complete ? r.sub + r.mob : null); fill('utility_cost', r.complete && r.utility ? r.utility : null);
  render();
}
const line = o => Object.assign({ key: 'k' + nextKey++, qty: '', price: '', use: '' }, o);
$('cpick').onchange = e => { const v = e.target.value; if (!v) return; costLines.push(v === '__own' ? line({ custom: true, group: 'Other', name: '', unit: '' }) : line({ id: v })); drawCost(); const k = costLines[costLines.length - 1].key, f = document.querySelector(`[data-c="${k}"][data-f="${v === '__own' ? 'name' : 'qty'}"]`); if (f) f.focus(); };
$('cusual').onclick = () => { USUAL.forEach(id => { if (!costLines.some(l => l.id === id)) costLines.push(line({ id })); }); const at = id => UNIT.items.findIndex(i => i.id === id); costLines.sort((a, b) => (a.custom ? 999 : at(a.id)) - (b.custom ? 999 : at(b.id))); drawCost(); };
document.addEventListener('input', e => {
  const d = e.target.dataset;
  if (d.c) { const l = costLines.find(x => x.key === d.c); if (l) { l[d.f] = e.target.value; updateCost(); } }
  else if (/^c_/.test(e.target.id)) { costSet[e.target.id.slice(2)] = e.target.value; updateCost(); }
});
document.addEventListener('click', e => { const b = e.target.closest('[data-ref]'); if (!b) return; const l = costLines.find(x => x.key === b.dataset.ref); if (l) { l.price = String(UNIT.items.find(i => i.id === l.id).ref.price); drawCost(); } });
document.addEventListener('click', e => { const b = e.target.closest('[data-cx]'); if (b) { costLines = costLines.filter(l => l.key !== b.dataset.cx); drawCost(); } });
new MutationObserver(() => { if (UNIT && drawCost.county !== $('county').value) { drawCost.county = $('county').value; drawCost(); } }).observe($('city'), { childList: true });

// ---- fee proposal ----
function drawProp() {
  $('prates').innerHTML = prop.roles.map((r, i) => `<label class="f">${esc(r.name)}, $ per hour<input data-r="${i}" value="${esc(r.rate)}" inputmode="decimal" placeholder="Your rate"></label>`).join('');
  for (const k of ['firm', 'client', 'rounds', 'extra', 'roundTo', 'markup']) $('p_' + k).value = prop[k];
  $('ptasks').innerHTML = prop.tasks.map((t, i) => `<div class="card${t.on ? '' : ' dim'}"><div class="ghead"><label class="chk"><input type="checkbox" data-t="${i}" data-f="on"${t.on ? ' checked' : ''} aria-label="Include ${esc(t.name)}"></label><input data-t="${i}" data-f="name" value="${esc(t.name)}" aria-label="Task name" style="font-weight:700"><b class="amt" data-tf="${i}"></b><button class="b x" type="button" data-tx="${i}" aria-label="Remove ${esc(t.name)}">&times;</button></div>
    ${t.on ? `<textarea data-t="${i}" data-f="scope" rows="2" aria-label="What's included">${esc(t.scope)}</textarea><div class="hrs">${prop.roles.map((r, j) => `<label class="f">${esc(r.name)}, hrs<input data-t="${i}" data-h="${j}" value="${esc(t.hours[j])}" inputmode="decimal"></label>`).join('')}<label class="f">Outside consultants, $<input data-t="${i}" data-f="sub" value="${esc(t.sub)}" inputmode="decimal"></label><label class="f">Set the fee yourself, $<input data-t="${i}" data-f="fee" value="${esc(t.fee)}" inputmode="decimal"></label></div>` : ''}</div>`).join('');
  updateProp();
}
function updateProp() {
  const r = FP.price(prop); let k = 0;
  prop.tasks.forEach((t, i) => { const el = document.querySelector(`[data-tf="${i}"]`), x = t.on ? r.tasks[k++] : null; el.textContent = !x ? '' : x.fee != null ? usd(x.fee) : x.how === 'rate' ? 'Needs a rate' : 'Needs hours'; el.classList.toggle('open', !x || x.fee == null); });
  $('prtotal').textContent = r.total == null ? '-' : usd(r.total);
  $('pinside').textContent = r.hours ? `${qn(r.hours)} hours. The client doesn't see hours or rates.` : '';
  $('pissues').innerHTML = r.issues.slice(0, 3).map(x => `<div>${esc(x)}</div>`).join('');
  const st = last && last.stack.counts, fees = st && st.included && !st.open ? last.stack.total : null, n = FP.num(prop.rounds), hr = FP.num(prop.extra);
  $('propdoc').innerHTML = `<div class="doc"><h2>${esc(prop.firm || 'Your firm')}</h2><div class="dh"><div><small>Fee proposal for</small><b>${esc(prop.client || 'Client')}</b></div><div><small>Project</small><b>${esc($('name').value || 'Project name')}</b></div><div><small>Date</small><b>${new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}</b></div></div>
    <table>${r.tasks.map((t, i) => `<tr><td><b>${i + 1}. ${esc(t.name)}</b><div>${esc(t.scope)}</div></td><td class="n">${t.fee == null ? '-' : usd(t.fee)}</td></tr>`).join('')}<tr class="tt"><td>Total fee</td><td class="n">${r.total == null ? '-' : usd(r.total)}</td></tr></table>
    <ul>${n ? `<li>Includes up to ${qn(n)} ${n === 1 ? 'round' : 'rounds'} of agency comments per submittal.${hr ? ` Work past that is ${usd(hr)} an hour.` : ''}</li>` : ''}<li>Agency and permit fees are paid by the client and aren't included.${fees != null ? ` Planning estimate for this site: ${usd0(fees)}.` : ''}</li></ul></div>`;
}
document.addEventListener('input', e => {
  const t = e.target, d = t.dataset;
  if (d.r != null) prop.roles[+d.r].rate = t.value;
  else if (d.t != null && d.h != null) prop.tasks[+d.t].hours[+d.h] = t.value;
  else if (d.t != null && d.f !== 'on') prop.tasks[+d.t][d.f] = t.value;
  else if (/^p_/.test(t.id)) prop[t.id.slice(2)] = t.value;
  else if (t.id !== 'name') return;
  updateProp();
});
document.addEventListener('change', e => { const d = e.target.dataset; if (d.t != null && d.f === 'on') { prop.tasks[+d.t].on = e.target.checked; drawProp(); } else if (UNIT) updateProp(); });
document.addEventListener('click', e => { const b = e.target.closest('[data-tx]'); if (b) { prop.tasks.splice(+b.dataset.tx, 1); drawProp(); } });
$('ptask').onclick = () => { prop.tasks.push({ name: 'New task', scope: '', on: true, hours: prop.roles.map(() => ''), sub: '', fee: '' }); drawProp(); };

// ---- save and open: one file on the user's computer ----
const FIELDS = ['name', 'county', 'city', 'stateRoad', 'type', 'units', 'bldg_sqft', 'site_acres', 'stage', 'plat', ...MORE];
const str = v => v == null ? '' : String(v).slice(0, 2000);
function project() {
  return { even_project: 1, saved: new Date().toISOString(), site: Object.fromEntries(FIELDS.filter(f => !filled[f]).map(f => [f, $(f).value])), checks: { newBuilding: $('newBuilding').checked, connects: $('connects').checked },
    utilities: [...document.querySelectorAll('[data-u]:checked')].map(x => x.dataset.u), picks, parcels, cost: { lines: costLines.map(({ key, ...l }) => l), set: costSet }, proposal: prop };
}
function readProject(text) {
  let d; try { d = JSON.parse(text); } catch (e) { return null; }
  if (!d || d.even_project !== 1) return null;
  const c = d.cost || {}, p = d.proposal || {}, s = FP.starter(), arr = v => Array.isArray(v) ? v : [];
  const lines = arr(c.lines).map(l => line(l.custom ? { custom: true, group: 'Other', name: str(l.name), unit: str(l.unit), qty: str(l.qty), price: str(l.price) } : { id: str(l.id), qty: str(l.qty), price: str(l.price), use: str(l.use) })).filter(l => l.custom || UNIT.items.some(i => i.id === l.id));
  const set = Object.fromEntries(Object.keys(costSet).map(k => [k, str((c.set || {})[k])])); if (!C.STAGES[set.stage]) set.stage = 'concept';
  const roles = s.roles.map((r, i) => ({ name: r.name, rate: str((arr(p.roles)[i] || {}).rate) }));
  const pr = Object.assign(s, Object.fromEntries(['firm', 'client', 'rounds', 'extra', 'roundTo', 'markup'].map(k => [k, str(p[k])])), { roles }, Array.isArray(p.tasks) ? { tasks: p.tasks.map(t => ({ name: str(t.name), scope: str(t.scope), on: t.on !== false, hours: roles.map((r, i) => str(arr(t.hours)[i])), sub: str(t.sub), fee: str(t.fee) })) } : {});
  const pk = {}; Object.entries(d.picks || {}).forEach(([id, v]) => { if (RULES.some(r => r.id === id) && v && typeof v === 'object') { const o = {}; ['tier', 'col', 'qty', 'manual'].forEach(k => { if (v[k] != null) o[k] = str(v[k]); }); if (typeof v.on === 'boolean') o.on = v.on; pk[id] = o; } });
  return { site: d.site || {}, checks: d.checks || {}, utilities: arr(d.utilities), picks: pk, parcels: arr(d.parcels).map(r => Object.fromEntries(P.FIELDS.map(f => [f, str((r || {})[f])]))), lines, set, proposal: pr };
}
$('jsave').onclick = () => {
  const a = document.createElement('a'), nm = ($('name').value || 'project').replace(/[^\w]+/g, '-').slice(0, 40);
  a.href = URL.createObjectURL(new Blob([JSON.stringify(project(), null, 1)], { type: 'application/json' })); a.download = `${nm}-${new Date().toLocaleDateString('en-CA')}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};
let jFor = 'open';
$('jopen').onclick = () => { jFor = 'open'; $('jfile').click(); };
$('ccmp').onclick = () => { jFor = 'compare'; $('jfile').click(); };
$('jfile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  const d = readProject(await f.text()); if (!d) { alert('That file is not a project saved from here.'); return; }
  if (jFor === 'compare') { costBefore = { file: f.name, lines: d.lines, set: d.set, county: d.site.county || $('county').value }; updateCost(); return; }
  Object.keys(filled).forEach(k => fill(k, null));
  if (E.COUNTIES[d.site.county]) $('county').value = d.site.county; fillPlaces(); drawCost.county = $('county').value;
  FIELDS.forEach(k => { if (k !== 'county') $(k).value = d.site[k] == null ? '' : str(d.site[k]); });
  ['newBuilding', 'connects'].forEach(k => { $(k).checked = d.checks[k] !== false; });
  document.querySelectorAll('[data-u]').forEach(x => { x.checked = d.utilities.includes(x.dataset.u); });
  picks = d.picks; parcels = d.parcels.length ? d.parcels : [newRow()]; costLines = d.lines; costSet = d.set; prop = d.proposal; costBefore = null;
  drawInputs(); drawParcels(); drawCost(); drawProp();
};
['cpdf', 'ppdf'].forEach(id => { $(id).onclick = () => window.print(); });
['cxlsx', 'pxlsx'].forEach(id => { $(id).onclick = () => $('xlsx').onclick(); });

// ---- Excel sheets for the two tabs (live formulas) ----
function workSheets(wb) {
  if (!UNIT) return;
  const r = costNow(), k = r.rows.length;
  if (k) {
    const s = 5, z = s + k - 1, t = z + 2;
    const ws = XLSX.utils.aoa_to_sheet([['Opinion of probable cost: planning estimate for PE review. Not sealed or signed.'], [$('name').value || '', E.COUNTIES[$('county').value], r.open.length ? r.open.length + ' open lines' : ''], [], ['Item', 'Group', 'Quantity', 'Unit', 'Unit price', 'Amount', 'Price from', 'FDOT item']]
      .concat(r.rows.map((x, i) => [x.item.name, x.group, x.qty, UNITS[x.item.unit] || x.item.unit, x.price, x.amount == null ? 'OPEN' : { f: `ROUND(C${s + i}*E${s + i},2)` }, sourceText(x), x.item.code || '']))
      .concat([[], ['Subtotal', '', '', '', '', { f: `SUM(F${s}:F${z})` }], ['Mobilization %', '', '', '', r.mobPct || 0, { f: `ROUND(F${t}*E${t + 1}/100,2)` }], ['Contingency %', C.STAGES[r.stage].label, '', '', r.contPct, { f: `ROUND((F${t}+F${t + 1})*E${t + 2}/100,2)` }], ['Opinion of probable cost', '', '', '', '', { f: `F${t}+F${t + 1}+F${t + 2}` }]])
      .concat(r.bondPct != null ? [['Bond %', '', '', '', r.bondPct, { f: `ROUND(F${t + 3}*E${t + 4}/100,2)` }]] : []).concat([[], [UNIT.source], [UNIT.source_url]]));
    ws['!cols'] = [44, 28, 12, 10, 14, 16, 60, 14].map(wch => ({ wch })); XLSX.utils.book_append_sheet(wb, ws, 'Construction cost');
  }
  const p = FP.price(prop);
  if (p.hours || p.total) {
    const ws = XLSX.utils.aoa_to_sheet([['Fee proposal, inside copy. Do not send: shows hours and rates.'], [], ['Task', ...prop.roles.map(x => x.name), 'Hours', 'Labor', 'Consultants with markup', 'Our cost basis', 'Fee'], ['Rate per hour', ...prop.roles.map(x => FP.num(x.rate))]]
      .concat(prop.tasks.filter(t => t.on).map((t, i) => { const n = 5 + i, x = p.tasks[i]; return [t.name, ...t.hours.map(FP.num), { f: `SUM(B${n}:F${n})` }, { f: `SUMPRODUCT(B${n}:F${n},B$4:F$4)` }, x.sub, { f: `H${n}+I${n}` }, x.fee]; }))
      .concat([['Total', '', '', '', '', '', ...['G', 'H', 'I', 'J', 'K'].map(c => ({ f: `SUM(${c}5:${c}${4 + p.tasks.length})` }))]]));
    ws['!cols'] = [28, 12, 16, 16, 16, 10, 10, 14, 22, 16, 14].map(wch => ({ wch })); XLSX.utils.book_append_sheet(wb, ws, 'Fee proposal (inside)');
  }
}

openTab('fees'); drawProp();
fetch('/data/site_fees/unit_prices.json', { cache: 'no-store' }).then(r => r.json()).then(d => { UNIT = d; $('csrc').href = d.source_url; $('csrc').textContent = d.source; drawCost.county = $('county').value; drawCost(); })
  .catch(() => { $('clines').innerHTML = '<div class="card">Could not load the prices. Refresh the page.</div>'; });
