// Even OS fee proposal: pure logic (no DOM, no network) so tests run it in Node.
// Hours x the firm's own rates, by task. The client sees one lump sum per task; hours and rates stay inside.
(function (root) {
  const num = v => { const s = String(v == null ? '' : v).replace(/[$,\s]/g, ''); return s === '' || isNaN(+s) ? null : +s; };
  const round2 = n => Math.round((n + Number.EPSILON) * 100) / 100;
  const ROLES = ['Principal', 'Project manager', 'Project engineer', 'Designer / CAD', 'Admin'];
  const TASKS = [
    ['Due diligence', 'Review the site, zoning, utilities and agency requirements. Summarize what the site needs and what could stop it.'],
    ['Site plan', 'Prepare the site plan package and submit it to the city.'],
    ['Civil plans', 'Paving, grading, drainage, water and sewer construction plans.'],
    ['Permitting', 'Submit to the agencies, answer their comments and track the approvals.'],
    ['Construction support', 'Shop drawings, questions from the contractor, site visits and closeout documents.'],
  ];
  const starter = () => ({ client: '', firm: '', rounds: '', extra: '', roundTo: '', markup: '',
    roles: ROLES.map(name => ({ name, rate: '' })), tasks: TASKS.map(([name, scope]) => ({ name, scope, on: true, hours: ROLES.map(() => ''), sub: '', fee: '' })) });

  function price(p) {
    const step = num(p.roundTo), mk = num(p.markup), issues = [];
    const tasks = p.tasks.filter(t => t.on).map(t => {
      let hrs = 0, labor = 0, missing = false; const name = String(t.name || '').trim() || 'Task';
      p.roles.forEach((r, i) => { const h = num(t.hours[i]); if (!h) return; hrs += h; const rate = num(r.rate); if (rate == null) { missing = true; if (!issues.includes('Add a rate for ' + r.name)) issues.push('Add a rate for ' + r.name); } else labor += h * rate; });
      const sub = num(t.sub), subCost = sub ? round2(sub * (1 + (mk || 0) / 100)) : 0, typed = num(t.fee);
      let fee = null, how = '';
      if (typed != null) { fee = typed; how = 'typed'; }
      else if (missing) how = 'rate';
      else if (!hrs && !subCost) { how = 'empty'; issues.push(name + ': add hours'); }
      else { fee = labor + subCost; if (step > 0) fee = Math.ceil(round2(fee) / step) * step; fee = round2(fee); how = 'figured'; }
      return { name, scope: String(t.scope || '').trim(), hours: hrs, labor: round2(labor), sub: subCost, cost: missing ? null : round2(labor + subCost), fee, how };
    });
    const ready = tasks.length > 0 && tasks.every(t => t.fee != null);
    if (!tasks.length) issues.push('Turn on at least one task');
    return { tasks, hours: tasks.reduce((a, t) => a + t.hours, 0), total: ready ? round2(tasks.reduce((a, t) => a + t.fee, 0)) : null, ready, issues };
  }

  const api = { ROLES, TASKS, num, starter, price };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.SiteProposal = api;
})(this);
