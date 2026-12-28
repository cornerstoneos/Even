// Admin sales CRM (founder spec 2026-10-23): the math behind /admin and the walls
// that keep it away from contractors. Database lock (RLS) is checked live in Supabase;
// these tests cover the page logic and that the contractor app never loads admin code.
const fs=require('fs'),path=require('path');
let pass=0,fail=0;
const check=(n,c,d)=>{c?(pass++,console.log(`  PASS  ${n}`)):(fail++,console.log(`  FAIL  ${n}\n         ${d}`))};
const CRM=require('../admin/core.js');
const root=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');

console.log('\n=== Rolling daily target ===');
const T=(d,n)=>Array.from({length:n},()=>({touch_date:d}));
// Week of Mon 2026-10-19 .. Sat 2026-10-24. Goal 630, floor 10.
let r=CRM.rollingTarget({today:'2026-10-19',goal:630,floor:10,touches:[]});
check('Monday with nothing done: 630 / 6 days = 105', r.target===105&&r.left===6, JSON.stringify(r));
r=CRM.rollingTarget({today:'2026-10-21',goal:630,floor:10,touches:[...T('2026-10-19',100),...T('2026-10-20',50)]});
check('Wednesday after 150: (630-150) / 4 = 120', r.target===120&&r.left===4, JSON.stringify(r));
r=CRM.rollingTarget({today:'2026-10-21',goal:630,floor:10,touches:[...T('2026-10-19',100),...T('2026-10-21',40)]});
check('today\'s own touches do not move today\'s target', r.target===Math.ceil(530/4)&&r.doneWeek===140, JSON.stringify(r));
r=CRM.rollingTarget({today:'2026-10-24',goal:630,floor:10,touches:T('2026-10-20',700)});
check('goal already beaten: never below the floor of 10', r.target===10, JSON.stringify(r));
r=CRM.rollingTarget({today:'2026-10-25',goal:630,floor:10,touches:[]});
check('Sunday is a day off', r.dayOff===true&&r.target===0, JSON.stringify(r));
r=CRM.rollingTarget({today:'2026-10-26',goal:630,floor:10,touches:T('2026-10-24',300)});
check('last week\'s touches do not count toward this week', r.target===105&&r.doneWeek===0, JSON.stringify(r));
check('week starts Monday (Sunday belongs to the week before)', CRM.weekStart('2026-10-25')==='2026-10-19'&&CRM.weekStart('2026-10-19')==='2026-10-19');
check('Eastern date at 11pm ET is still that day', CRM.etToday(new Date('2026-10-24T03:30:00Z'))==='2026-10-23');

console.log('\n=== Rates per channel ===');
const tc=[{channel:'call',outcome:'no answer'},{channel:'call',outcome:'yes'},{channel:'call',outcome:'appointment'},{channel:'call',outcome:'sale'},
  {channel:'ig',outcome:'no answer'},{channel:'ig',outcome:'no answer'}];
const rt=CRM.channelRates(tc);
check('calls: yes rate counts yes + appointment + sale', rt.call.yesRate===0.75, rt.call.yesRate);
check('calls: appointment rate counts appointment + sale', rt.call.apptRate===0.5, rt.call.apptRate);
check('calls: close rate and touches per sale', rt.call.closeRate===0.25&&rt.call.touchesPerSale===4, JSON.stringify(rt.call));
check('a channel with no sale shows no touches-per-sale (not infinity)', rt.ig.touchesPerSale===null&&rt.tiktok.touches===0);

console.log('\n=== Stage and follow-up rules ===');
check('first touch moves New to Contacted', CRM.stageAfter('New','no answer')==='Contacted');
check('appointment moves to Demo, sale to Customer, not interested to Lost',
  CRM.stageAfter('Contacted','appointment')==='Demo'&&CRM.stageAfter('Demo','sale')==='Customer'&&CRM.stageAfter('Contacted','not interested')==='Lost');
check('a Customer is never moved back', CRM.stageAfter('Customer','not interested')==='Customer'&&CRM.stageAfter('Customer','no answer')==='Customer');
check('no answer follows up in 3 days; sale and not interested get none',
  CRM.defaultFollowUp('no answer','2026-10-23')==='2026-10-26'&&CRM.defaultFollowUp('sale','2026-10-23')===null&&CRM.defaultFollowUp('not interested','2026-10-23')===null);
const due=CRM.followUpsDue([
  {lead_id:'L1',created_at:'1',next_follow_up:'2026-10-20'},
  {lead_id:'L1',created_at:'2',next_follow_up:'2026-10-30'},   // newer touch pushed it out
  {lead_id:'L2',created_at:'1',next_follow_up:'2026-10-23'},
  {lead_id:'L3',created_at:'1',next_follow_up:'2026-10-22'},   // blocked (do not contact)
  {lead_id:null,created_at:'1',next_follow_up:'2026-10-01'}],'2026-10-23','lead_id',id=>id!=='L3');
check('follow-ups due use only the latest touch per lead and skip blocked leads', due.length===1&&due[0].lead_id==='L2', JSON.stringify(due));

console.log('\n=== By city + IDs + CSV ===');
const bc=CRM.byCity([{id:'L1',city:'Miami',stage:'Customer'},{id:'L2',city:'Miami',stage:'New'},{id:'L3',city:null,stage:'New'}],
  [{lead_id:'L1',outcome:'sale'},{lead_id:'L2',outcome:'no answer'},{lead_id:null,outcome:'yes'}],[{city:'Miami',status:'complete'}]);
const mia=bc.find(x=>x.city==='Miami');
check('by city: leads, touches, yeses, customers, permit coverage', mia&&mia.leads===2&&mia.touches===2&&mia.yeses===1&&mia.customers===1&&mia.coverage==='complete', JSON.stringify(bc));
check('leads with no city are grouped, not dropped', bc.some(x=>x.city==='(no city)'&&x.leads===1));
check('next ID continues the L### / V### numbering', CRM.nextId('L',[{id:'L009'},{id:'L337'}])==='L338'&&CRM.nextId('V',[])==='V001');
const csv=CRM.toCSV([{a:'x, "y"',b:'=HYPERLINK("bad")',c:['p','q'],d:null}],['a','b','c','d']);
check('CSV quotes commas and quotes, joins lists', csv.includes('"x, ""y"""')&&csv.includes('"p; q"'), csv);
check('CSV defuses spreadsheet formulas', csv.includes(`"'=HYPERLINK(""bad"")"`), csv);

console.log('\n=== Call list set the night before (2026-12-05) ===');
const LL=[{id:'L001',phone:'(305) 555-0001',stage:'New',source:'dbpr'},{id:'L002',phone:'(305) 555-0002',stage:'New',source:'truck'},
  {id:'L003',phone:'(305) 555-0003',stage:'New',source:'truck'},{id:'L004',phone:'',stage:'New',source:'truck'},
  {id:'L005',phone:'(305) 555-0005',stage:'Contacted',source:'truck'},{id:'L006',phone:'(305) 555-0006',stage:'New',source:'truck',do_not_contact:true}];
let cl=CRM.callList(LL,[],null,'2026-12-07');
check('no list set: uncalled leads with a phone, trucks first', cl.planned===0&&cl.auto.map(l=>l.id).join()==='L002,L003,L001', cl.auto.map(l=>l.id).join());
cl=CRM.callList(LL,[{lead_id:'L003',touch_date:'2026-12-07'}],{date:'2026-12-07',ids:['L005','L003','L006']},'2026-12-07');
check('list set for today: its leads first in order, touched-today drop out, do-not-contact never shows', cl.planned===2&&cl.plannedDone===1&&cl.plannedLeft.map(l=>l.id).join()==='L005', JSON.stringify(cl.plannedLeft));
check('leads on the list are not repeated in the fallback list', !cl.auto.some(l=>l.id==='L005'||l.id==='L003'));
cl=CRM.callList(LL,[],{date:'2026-12-06',ids:['L005']},'2026-12-07');
check("yesterday's list does not show today", cl.planned===0);
check('script fills [name] and [city] from the lead, leaves the rest marked', CRM.fillScript('Hey [name] in [city], saw your truck on [road]',{name:'Joe',city:'Davie'})==='Hey Joe in Davie, saw your truck on [road]');
check('script fills [trade] in plain words', CRM.fillScript('I work with [trade] contractors',{trade:'Plumbing'})==='I work with plumbing contractors'&&CRM.fillScript('[trade]',{trade:'HVAC (maintenance, repair)'})==='HVAC'&&CRM.fillScript('[trade]',{})==='[trade]');
check('script with no lead keeps [name]', CRM.fillScript('Hey [name]',null)==='Hey [name]');

console.log('\n=== Contractors never get admin code ===');
const app=root('index.html');
check('the contractor app does not load or link the admin page', !/admin\/core\.js|\/admin\/|crm_/.test(app));
const adm=root('admin/index.html');
check('admin page loads its logic from admin/core.js', /<script src="core\.js"><\/script>/.test(adm));
check('admin page checks access with the database gate before loading data', adm.indexOf("rpc('crm_can_access')")>0&&adm.indexOf("rpc('crm_can_access')")<adm.indexOf('await loadAll()'));
check('admin page is not indexed by search engines', /noindex/.test(adm)&&/\/admin\/\*[\s\S]*X-Robots-Tag: noindex/.test(root('_headers')));
check('the sales script text is not in the public admin page (it loads from the locked crm_settings table)', !/who handles your estimates/i.test(adm)&&/S\.settings\.script/.test(adm));
check('admin installs as its own home-screen app scoped to /admin/', /rel="manifest" href="manifest\.webmanifest"/.test(adm)&&JSON.parse(root('admin/manifest.webmanifest')).start_url==='/admin/');
check('phone inputs are 16px so iPhone does not zoom in', /select,input,textarea\{font-size:16px\}/.test(adm));
check('admin page holds no lead data (no phone numbers in the source)', !/\(\d{3}\) \d{3}-\d{4}/.test(adm));
check('admin page uses only the public key (no service key)', !/service_role|SUPABASE_SERVICE/.test(adm));
const blocks=[...adm.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)];
let ok=true; for(const m of blocks){try{new Function(m[1]);}catch(e){ok=false;}}
check('admin page script parses', ok&&blocks.length===1);
// Truck vs list intro (founder 12/7)
check('isTruck: tag truck or source mentions a truck', CRM.isTruck({tags:['truck']})&&CRM.isTruck({tags:[],source:'Truck - Collins Ave'})&&!CRM.isTruck({tags:['dbpr'],source:'DBPR license file'}));
check('introLine: truck lead sees only the truck intro, label removed', CRM.introLine('Truck lead: "Hey"',{id:'L1',tags:['truck']})==='"Hey"'&&CRM.introLine('List lead: "Hey"',{id:'L1',tags:['truck']})===null);
check('introLine: list lead sees only the list intro', CRM.introLine('List lead: "Hi"',{id:'L2',tags:[]})==='"Hi"'&&CRM.introLine('Truck lead: "Hi"',{id:'L2',tags:[]})===null);
check('introLine: no lead on the call shows both; other lines untouched', CRM.introLine('Truck lead: x',null)==='Truck lead: x'&&CRM.introLine('Then the reason',{id:'L1'})==='Then the reason');
check('script uses introLine; lead card shows Truck/List', /CRM\.introLine\(x, l\)/.test(adm)&&/CRM\.isTruck\(l\) \? 'Truck' : 'List'/.test(adm));
// Home (founder 12/5): first tab, text kept in crm_settings 'home', directives/content/foundation owner-only
check('Home is the first tab and opens by default', /<button data-go="home" class="on">Home<\/button><button data-go="today">/.test(adm)&&/<section data-tab="today" class="hide">/.test(adm));
check('Home text is not in the public file (no directives or funnel copy)', !/Makinton|Reach who decides|Make the connection/.test(adm));
check('Home: tasks, tonight, decide and content show only for the owner', /owner \? listCard\('Your tasks'/.test(adm)&&/\$\{owner \? `<h2>Content today/.test(adm));
check('Home: Done clears an item and logs it; answers are saved on the question', /v\.cleared = v\.cleared \|\| \[\]/.test(adm)&&/q\.answer = a\.dataset\.v/.test(adm));
check('Home: market map has all 46 markets, 3 South Florida', (()=>{const t=root('admin/usmap.js');const m=JSON.parse(t.slice(t.indexOf('=')+1).trim().replace(/;$/,''));return m.dots.length===46&&m.dots.filter(d=>d.g==='sf').length===3;})());
check('Home: role read from crm_members, unknown = rep', /from\('crm_members'\)\.select\('role'\)/.test(adm)&&/\|\| 'rep'/.test(adm));
// Call card (founder 12/16): one tap = one save, plus a typed note
check('outcome tap locks the whole row while saving and skips a repeat within 60s', /SAVING\.add\(k\); row\.forEach\(b => b\.disabled = true\)/.test(adm)&&/Date\.now\(\) - last < 60000/.test(adm)&&/finally \{\s*SAVING\.delete\(k\)/.test(adm));
check('typed note box saves with the outcome (joined with the quick note)', /class="tnote/.test(adm)&&/note = \[note, typed\]\.filter\(Boolean\)\.join/.test(adm));
check('a failed save returns false so it is not marked as saved', /if \(error\) \{ fail\(error\); return false; \}/.test(adm));

console.log('\n=== How far did the call get (2026-12-28) ===');
{ const o=CRM.callOutcome;
  check('each step and ending maps to the right result', o(1)==='no answer'&&o(2)==='answered'&&o(4)==='answered'&&o(5)==='yes'&&o(3,'callback')==='call back'&&o(4,'booked')==='appointment'&&o(4,'no')==='not interested'&&o(2,'dnc')==='not interested'&&o(5,'sold')==='sale');
  check('a note is only asked for on a no, a yes or a promised time', !CRM.noteNeeded(1)&&!CRM.noteNeeded(2)&&!CRM.noteNeeded(2,'dnc')&&CRM.noteNeeded(4,'no')&&CRM.noteNeeded(5)&&CRM.noteNeeded(2,'callback'));
  const t=(step,n,x={})=>Array.from({length:n},()=>({channel:'call',lead_id:'L1',touch_date:'2026-12-28',step,...x}));
  const f=CRM.callFunnel([...t(1,78),...t(2,13),...t(3,2),...t(4,6),...t(5,1),...t(5,4,{channel:'ig'}),...t(5,4,{touch_date:'2026-12-20'}),...t(5,3,{lead_id:null})],'2026-12-28','2027-01-03');
  check('reaching step 4 counts 2 and 3 too: 100 calls, 22 picked up, 9 owners, 7 heard why, 1 will try', f.join()==='100,22,9,7,1', f.join());
  const w=CRM.weakStep(f); check('names the step that loses the most of them', w.step===4&&w.of===7&&w.lost===6, JSON.stringify(w));
  check('says nothing on too few pickups', CRM.weakStep([50,19,1,1,0])===null);
  check('old calls count only what their result proves', CRM.stepOf({outcome:'no answer'})===1&&CRM.stepOf({outcome:'follow up'})===2&&CRM.stepOf({outcome:'appointment'})===5);
  const B=require('../lib/scoreboard'), now=Date.parse('2026-12-30T15:00:00Z'), e=(event,at,x)=>({event,created_at:at,...x});
  const wk=B.weeks([e('estimate_run','2026-12-01T15:00:00Z',{device_hash:'old'}),e('estimate_run','2026-12-28T15:00:00Z',{device_hash:'old'}),e('estimate_run','2026-12-28T15:00:00Z',{device_hash:'new'}),e('estimate_run','2026-12-29T15:00:00Z',{device_hash:'new'}),
    e('estimate_run','2026-12-29T16:00:00Z',{user_id:'u1'}),e('estimate_run','2026-12-29T16:00:00Z',{user_id:'u2'}),e('estimate_run','2026-12-29T16:00:00Z',{user_id:'ours'}),e('limit_hit','2026-12-29T17:00:00Z',{user_id:'u1'}),
    e('pro_started','2026-12-30T01:00:00Z',{user_id:'u1',plan:'annual'}),e('pro_started','2026-12-28T04:30:00Z',{user_id:'u2',plan:'monthly'}),e('pro_started','2026-12-29T17:00:00Z',{user_id:'ours',plan:'annual'})],{now,internal:new Set(['ours']),counts:{u1:4,u2:1}});
  check('first jobs: each person once, on their first day; sign-ups already counted as a phone are not counted twice; ours never', wk[0].start==='2026-12-28'&&wk[0].first===2&&wk[0].limit===1&&wk[0].annual===1, JSON.stringify(wk));
  { const g=B.weeks([e('visit','2026-12-28T15:00:00Z',{device_hash:'a',source:'fb'}),e('visit','2026-12-29T15:00:00Z',{device_hash:'a',source:'ig'}),e('visit','2026-12-29T15:00:00Z',{device_hash:'b'}),e('job_start','2026-12-29T15:00:00Z',{device_hash:'a'}),e('job_start','2026-12-29T16:00:00Z',{device_hash:'a'}),
      e('job_failed','2026-12-29T15:01:00Z',{device_hash:'a'}),e('estimate_run','2026-12-29T16:01:00Z',{device_hash:'a'}),e('estimate_run','2026-12-29T16:01:00Z',{device_hash:'b'}),e('visit','2026-12-29T17:00:00Z',{user_id:'u9',source:'call'}),e('pro_started','2026-12-29T18:00:00Z',{user_id:'u9',plan:'annual'}),e('visit','2026-12-29T17:00:00Z',{user_id:'ours'}),
      e('link_shared','2026-12-29T17:00:00Z',{user_id:'u9'}),e('link_shared','2026-12-29T17:05:00Z',{user_id:'u9'}),e('page_open','2026-12-29T17:10:00Z',{user_id:'u9',device_hash:'c1'}),e('page_open','2026-12-29T17:11:00Z',{user_id:'u9',device_hash:'c1'}),e('page_open','2026-12-29T17:12:00Z',{user_id:'ours',device_hash:'c2'})],
      {now,internal:new Set(['ours']),counts:{},proposals:[{user_id:'u9',job_id:'j1',token:'t1',created_at:'2026-12-28T15:00:00Z',viewed_at:null,approved_at:null},{user_id:'u9',job_id:'j1',token:'t2',created_at:'2026-12-28T16:00:00Z',viewed_at:'2026-12-29T15:00:00Z',approved_at:'2026-12-29T16:00:00Z'},{user_id:'ours',token:'t3',created_at:'2026-12-28T16:00:00Z',viewed_at:'2026-12-29T15:00:00Z'}],requests:[{user_id:'u9',created_at:'2026-12-29T19:00:00Z'},{user_id:'ours',created_at:'2026-12-29T19:00:00Z'}]})[0];
    check('opened and started count people once, failures count each time', g.opened===3&&g.started===1&&g.failed===1, JSON.stringify(g));
    check('the first channel gets the credit, for jobs and for the sale', g.from.fb.first===1&&!g.from.ig&&g.from.unknown.first===1&&g.from.call.paid===1, JSON.stringify(g.from));
    check('sent, opened, yes: a remade link for the same job is one, ours never', g.sent===2&&g.seen===2&&g.yes===2, JSON.stringify(g)); }
  check('a sale at 11:30 Sunday night in Miami is last week', wk[0].monthly===0&&wk[1].monthly===1);
  check('Stripe amounts: $300 and $490 a year, $30 and $49 a month, unknown stays unknown', B.planFrom({amount_total:30000})==='annual'&&B.planFrom({amount_total:49000})==='annual'&&B.planFrom({amount_total:3000})==='monthly'&&B.planFrom({amount_total:4900})==='monthly'&&B.planFrom({})===null);
}
console.log(`\n──────────────\n${pass} passed, ${fail} failed\n`);
process.exit(fail?1:0);
