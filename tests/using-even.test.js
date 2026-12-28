// Admin "Hit the free limit" list, call days, and matching sign-ups to leads
// (founder 2026-12-27), against the real server.js with Supabase mocked.
const fs=require('fs'),os=require('os'),path=require('path'),{spawn}=require('child_process');
const A=require('../lib/accounts');
let pass=0,fail=0;const check=(n,c,d)=>{c?(pass++,console.log(`  PASS  ${n}`)):(fail++,console.log(`  FAIL  ${n}\n         ${d||''}`))};
console.log('\n=== Call days ===');
{ const T='2026-12-10T15:00:00Z', on=(d,calls=[])=>A.callPlan({lastRun:T,callDates:calls,now:Date.parse(`2026-12-${d}T18:00:00Z`)});
  check('the day they run out: call 1 is due', on('10').due&&on('10').done===0);
  check('after call 1, call 2 waits for day 2', !on('10',['2026-12-10']).due&&on('10',['2026-12-10']).next==='2026-12-12'&&on('12',['2026-12-10']).due);
  check('call 3 on day 7', !on('16',['2026-12-10','2026-12-12']).due&&on('17',['2026-12-10','2026-12-12']).due);
  check('after 3 calls: no more, the claim email is day 14', !on('20',['2026-12-10','2026-12-12','2026-12-17']).due&&on('20',['2026-12-10','2026-12-12','2026-12-17']).claim==='2026-12-24');
  check('calls from before they ran out do not count', on('10',['2026-12-01','2026-12-05']).done===0);
  check('evening in Miami stays the same day', A.ymd('2026-12-11T02:00:00Z')==='2026-12-10');
  check('phone reads any format; junk is dropped', A.last10('+1 (954) 775-9060')==='9547759060'&&A.last10('775-9060')===null&&A.showPhone('9547759060')==='(954) 775-9060');
  check('a silly saved total is ignored', A.priced({priced:{n:-1,total:5}})===null&&A.priced({priced:{n:2,total:'x'}})===null&&A.priced({priced:{n:5,total:84200.4}}).total===84200); }
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'even-using-')),DB=path.join(dir,'db.json'),LOG=path.join(dir,'log.txt');fs.writeFileSync(LOG,'');
const ago=d=>new Date(Date.now()-d*86400000).toISOString(), id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const user=(o)=>({is_pro:false,created_at:ago(20),prefs:{},...o});
fs.writeFileSync(DB,JSON.stringify({
  __users:{[id(1)]:user({email:'Joe_Smith@gmail.com',estimate_count:5,prefs:{priced:{n:5,total:84200},lang:'es'}}),[id(2)]:user({email:'nobody@gmail.com',estimate_count:6,prefs:{phone:'954-775-9060'}}),
    [id(3)]:user({email:'free@gmail.com',estimate_count:2}),[id(4)]:user({email:'twins@gmail.com',estimate_count:5}),[id(5)]:user({email:'ours@gmail.com',estimate_count:5,is_internal:true}),[id(6)]:user({email:'paid@gmail.com',estimate_count:9,is_pro:true}),
    [id(7)]:user({email:'back@gmail.com',estimate_count:6,bonus_estimates:3})},
  __events:[{event:'estimate_run',user_id:id(1),created_at:ago(0.01),trade:'Roofing',city:'Hialeah'},{event:'estimate_run',user_id:id(2),created_at:ago(1)},{event:'estimate_run',user_id:id(5),created_at:ago(0.02),trade:'Plumbing',city:'Davie'}],
  __crm_leads:[{id:'L001',business:'Joe Smith Roofing',email:'joe_smith@gmail.com',phone:'(305) 555-0100',app_user_id:null},{id:'L002',business:'JoeXSmith',email:'joexsmith@gmail.com',app_user_id:null},
    {id:'L003',business:'Phone Match AC',email:null,phone:'(954) 775-9060',app_user_id:null},{id:'L004',business:'Twin A',email:'twins@gmail.com',app_user_id:null},{id:'L005',business:'Twin B',email:'twins@gmail.com',app_user_id:null}],
  __crm_touches:[{lead_id:'L003',channel:'call',touch_date:A.ymd(ago(1))},{lead_id:'L003',channel:'ig',touch_date:A.ymd(ago(1))}]}));
let port=44100+Math.floor(Math.random()*300);
(async()=>{
  const srv=spawn(process.execPath,[path.join(__dirname,'helpers','scope-cache-server.js')],{env:{...process.env,FAKE_DB:DB,FAKE_LOG:LOG,PORT:String(port),USAGE_HASH_SECRET:'x',STRIPE_WEBHOOK_SECRET:'whsec_test'},stdio:['ignore','pipe','pipe']});
  await new Promise((r,j)=>{srv.stdout.on('data',d=>/running on port/.test(d)&&r());srv.on('exit',c=>j(new Error('exit '+c)));});srv.removeAllListeners('exit');srv.stderr.on('data',d=>process.env.DEBUG_SRV&&console.log('SRV',String(d)));
  const get=async tok=>{const r=await fetch(`http://localhost:${port}/api/admin/using-even`,{headers:{origin:'https://even-os.com',...(tok?{authorization:'Bearer '+tok}:{})}});return{s:r.status,b:await r.json().catch(()=>({}))};};
  const db=()=>JSON.parse(fs.readFileSync(DB,'utf8'));
  console.log('\n=== Who can see it ===');
  check('signed out: no', (await get()).s===401);
  check('a contractor account: no', (await get('tok-pro')).s===403);
  { const d=db(); const m=/'tok-pro': *\{ *id: *'([0-9a-f-]+)'/.exec(fs.readFileSync(path.join(__dirname,'helpers','scope-cache-server.js'),'utf8')); d.__crm_members=[{user_id:m[1],role:'owner'}]; fs.writeFileSync(DB,JSON.stringify(d)); }
  console.log('\n=== The list ===');
  const r=await get('tok-pro'), P=r.b.people||[], by=e=>P.find(p=>p.email.toLowerCase()===e);
  check('our own accounts and paying customers are not on it', r.s===200&&!by('ours@gmail.com')&&!by('paid@gmail.com'), JSON.stringify(r.b).slice(0,300));
  check('our own activity shows apart, and only ours', r.b.ours.length===1&&r.b.ours[0].email==='ours@gmail.com'&&r.b.ours[0].trade==='Plumbing', JSON.stringify(r.b.ours));
  const joe=by('joe_smith@gmail.com');
  check('matched by email, any capitals; an underscore is not a wildcard', joe.lead&&joe.lead.id==='L001', JSON.stringify(joe));
  check('shows what they priced, trade, and call 1 due', joe.priced.total===84200&&joe.trades[0]==='Roofing'&&joe.plan.due===true&&joe.phone==='(305) 555-0100');
  check('matched by the phone typed at sign-up; one call logged, DM not counted', by('nobody@gmail.com').lead?.id==='L003'&&by('nobody@gmail.com').plan.done===1&&by('nobody@gmail.com').plan.due===false, JSON.stringify(by('nobody@gmail.com')));
  check('two leads with the same email: no guess', by('twins@gmail.com').lead===null);
  check('claimed 3 more: back on free jobs, not at the limit', by('back@gmail.com').atLimit===false&&by('back@gmail.com').claimed===true&&by('back@gmail.com').limit===8);
  check('still on free ones comes after the limit list', by('free@gmail.com').atLimit===false&&P.findIndex(p=>!p.atLimit)>P.findIndex(p=>p.atLimit)&&P[0].plan.due);
  check('the match is saved on the lead', db().__crm_leads.find(l=>l.id==='L001').app_user_id===id(1)&&db().__crm_leads.find(l=>l.id==='L004').app_user_id===null);
  console.log('\n=== Steps and channels ===');
  { const ev=(b,tok)=>fetch(`http://localhost:${port}/api/event`,{method:'POST',headers:{origin:'https://even-os.com','content-type':'application/json','x-even-device':'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',...(tok?{authorization:'Bearer '+tok}:{})},body:JSON.stringify(b)}).then(r=>r.status);
    const last=()=>db().__events.slice(-1)[0], n0=db().__events.length;
    check('a job start is saved with its channel', await ev({event:'job_start',from:'fb'})===200&&last().event==='job_start'&&last().source==='fb', JSON.stringify(last()));
    check('a made-up channel is dropped, the step still counts', await ev({event:'job_failed',from:'<b>x'})===200&&last().event==='job_failed'&&!('source' in last()));
    check('sharing a link only counts for a signed-in contractor', await ev({event:'link_shared'})===200&&db().__events.length===n0+2&&await ev({event:'link_shared'},'tok-pro')===200&&last().event==='link_shared'&&!!last().user_id);
    check('the browser cannot claim a customer opened a page or a sale', await ev({event:'page_open'})===400&&await ev({event:'pro_started'})===400);
    const d=db(); d.__contractor_pages=[{user_id:id(1),slug:'joe-roofing',company:'Joe',active:true,trades:['Roofing']}]; fs.writeFileSync(DB,JSON.stringify(d));
    const open=q=>fetch(`http://localhost:${port}/api/q/joe-roofing${q}`).then(r=>r.status), c=()=>db().__events.filter(e=>e.event==='page_open'&&e.user_id===id(1)).length;
    const own=await open('?own=1'); await new Promise(r=>setTimeout(r,150)); const c1=c(), cust=await open(''); await new Promise(r=>setTimeout(r,150));
    check('a customer opening the quote page counts, the contractor checking it does not', own===200&&cust===200&&c1===0&&c()===1, [own,cust,c1,c()].join()); }
  console.log('\n=== Scoreboard and a sale ===');
  { const w=async tok=>{const r=await fetch(`http://localhost:${port}/api/admin/scoreboard`,{headers:{origin:'https://even-os.com',authorization:'Bearer '+tok}});return{s:r.status,b:await r.json()};};
    check('scoreboard is admin only', (await w('tok-free')).s===403);
    const crypto=require('crypto'), pay=JSON.stringify({type:'checkout.session.completed',data:{object:{client_reference_id:id(1),customer:'c1',amount_total:30000}}}), ts=Math.floor(Date.now()/1000);
    const sig=crypto.createHmac('sha256','whsec_test').update(`${ts}.${pay}`).digest('hex');
    const p=await fetch(`http://localhost:${port}/webhook/stripe`,{method:'POST',headers:{'content-type':'application/json','stripe-signature':`t=${ts},v1=${sig}`},body:pay});
    await new Promise(r=>setTimeout(r,500)); const d=db();
    check('a $300 sale is saved as annual', p.status===200&&d.__events.some(e=>e.event==='pro_started'&&e.user_id===id(1)&&e.plan==='annual'), JSON.stringify(d.__events.slice(-2)));
    check('and their lead turns into a Customer', d.__crm_leads.find(l=>l.id==='L001').stage==='Customer');
    const b=(await w('tok-pro')).b; check('4 weeks come back, newest first', b.weeks?.length===4&&b.weeks[0].start>b.weeks[1].start, JSON.stringify(b)); }
  srv.kill();
  const h=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8'), adm=fs.readFileSync(path.join(__dirname,'..','admin','index.html'),'utf8');
  console.log('\n=== App and admin wiring ===');
  check('phone at sign-up is optional, says a person calls and no texts (EN/ES)', /Phone \(optional\)/.test(h)&&/No texts\./.test(h)&&/Teléfono \(opcional\)/.test(h)&&/Sin mensajes de texto/.test(h));
  check('admin escapes what contractors typed', /esc\(who\(p\)\)/.test(adm)&&/esc\(money\(p\)\)/.test(adm)&&/esc\(p\.phone\)/.test(adm)&&/esc\(e\.email\)/.test(adm));
  fs.rmSync(dir,{recursive:true,force:true});
  console.log(`\n${pass} passed, ${fail} failed`);process.exit(fail?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
