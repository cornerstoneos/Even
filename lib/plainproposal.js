// The customer's page in plain words (founder 2027-01-01: "a tough read... they want to
// understand what they're paying for"). The light model groups the contractor's own lines
// and says them simply. It can only describe lines that are there: every line stays on the
// page word for word behind "See the details", and anything that fails a check falls back
// to the contractor's wording. No customer, company, address or price goes to the model.
const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s*[—–]\s*/g, ', ').replace(/\s+/g, ' ').trim().slice(0, n);

// "Run conduit, electrician share" and "..., helper share" are one line to a customer.
function detailLines(items) {
  const out = [];
  items.forEach(t => { const s = clean(t, 400).replace(/,\s*[a-z ]{3,24} share$/i, ''); if (s && !out.includes(s)) out.push(s); });
  return out;
}
const flat = p => p.scopeRows.flatMap(r => r.items.map(t => ({ c: r.category, t })));

function prompt(p) {
  const es = p.lang === 'es', S = flat(p);
  return `A contractor is sending a price to their customer, a homeowner or business owner who does not know the trade. Rewrite the contractor's list so the customer understands what they are paying for.

Write in ${es ? 'simple Spanish, speaking to the customer as "tú"' : 'simple English, speaking to the customer as "you"'}. "We" is the contractor. Short, warm, plain. No trade codes, part numbers, brands, sizes of wire or pipe, or abbreviations.

Rules:
- Say only what the lines say. Never add work, promises, timing, warranties, code claims or savings.
- Use a number only if that exact number is in the lines. Do not add numbers together. Write numbers as digits.
- Never mention prices, labor hours, workers or helpers.
- 2 to 6 parts, in the order the customer cares about. Group labor, delivery, equipment and clean-up with the work they belong to. If there is a permit line, give permits their own part.
- Every W number goes in exactly one part.
- One "out" entry for every X number. "what" names the thing in a few words. "note" is one short sentence, and only says who does it if the line says so or it is about something the customer supplies. Otherwise leave "note" empty.
- One "know" entry for every A number: the same condition, said simply.

WORK INCLUDED
${S.map((x, i) => `W${i + 1} [${x.c}] ${x.t}`).join('\n')}

NOT INCLUDED
${p.exclusions.map((t, i) => `X${i + 1} ${t}`).join('\n') || 'none'}

CONDITIONS
${p.assumptions.map((t, i) => `A${i + 1} ${t}`).join('\n') || 'none'}

Return ONLY this JSON:
{"title":"the job in 3 to 7 words","summary":"one sentence","parts":[{"title":"2 to 6 words","text":"one or two short sentences","w":[1,2]}],"out":[{"x":1,"what":"","note":""}],"know":[{"a":1,"text":""}]}`;
}

const nums = s => (String(s).match(/\d+(?:[.,/]\d+)*/g) || []);
const BANNED = /\$|guarantee|warrant|garant[ií]|\b(?:AWG|THHN|EMT|kAIC)\b|\bEven\b/i;
function parse(text, p) {
  const m = String(text || '').match(/\{[\s\S]*\}/); if (!m) return null;
  let o; try { o = JSON.parse(m[0]); } catch (e) { return null; }
  if (!o || !Array.isArray(o.parts)) return null;
  const S = flat(p), ok = (s, src) => { const have = new Set(nums(src)); return !!s && !BANNED.test(s) && nums(s).every(n => have.has(n)); };
  const all = S.map(x => x.t).join(' '), used = new Set(), parts = [];
  for (const q of o.parts.slice(0, 7)) {
    const w = (Array.isArray(q && q.w) ? q.w : []).map(Number).filter(n => Number.isInteger(n) && n >= 1 && n <= S.length && !used.has(n));
    const title = clean(q && q.title, 80), body = clean(q && q.text, 320);
    if (!w.length) continue; // words with no line behind them never show
    const src = w.map(n => S[n - 1].t).join(' ');
    if (!ok(title, src) || !ok(body, src)) return null;
    w.forEach(n => used.add(n));
    parts.push({ title, text: body, items: detailLines(w.map(n => S[n - 1].t)) });
  }
  const left = S.filter((x, i) => !used.has(i + 1)).map(x => x.t);
  if (!parts.length || left.length > S.length / 4) return null;
  if (left.length) parts.push({ title: p.lang === 'es' ? 'También incluido' : 'Also included', text: '', items: detailLines(left) });
  const title = clean(o.title, 90), summary = clean(o.summary, 300);
  if (!ok(title, all + ' ' + p.assumptions.join(' ')) || !ok(summary, all)) return null;
  const pick = (arr, key) => new Map((Array.isArray(arr) ? arr : []).map(x => [Number(x && x[key]), x]));
  const X = pick(o.out, 'x'), A = pick(o.know, 'a');
  return { title, summary, parts,
    out: p.exclusions.map((t, i) => { const q = X.get(i + 1) || {}, what = clean(q.what, 90), note = clean(q.note, 160); return ok(what, t) ? { what, note: ok(note, t) ? note : '' } : { what: clean(t, 400), note: '' }; }),
    know: p.assumptions.map((t, i) => { const s = clean((A.get(i + 1) || {}).text, 300); return ok(s, t) ? s : clean(t, 400); }) };
}
module.exports = { prompt, parse, detailLines };
