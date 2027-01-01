// Preview quote pages + proposal approval + QR + sample page (founder 12/26), against the
// real server with the database mocked.
const fs=require('fs'),os=require('os'),path=require('path'),{spawn}=require('child_process');
let pass=0,fail=0;const check=(n,c,d)=>{c?(pass++,console.log(`  PASS  ${n}`)):(fail++,console.log(`  FAIL  ${n}\n         ${d}`))};
const L=require('../lib/links');
const FREE='11111111-1111-1111-1111-111111111111',PRO='22222222-2222-2222-2222-222222222222',J1='33333333-3333-3333-3333-333333333333',J2='44444444-4444-4444-4444-444444444444';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'even-links-')),DB=path.join(dir,'db.json'),LOG=path.join(dir,'log.txt');fs.writeFileSync(LOG,'');
fs.writeFileSync(DB,JSON.stringify({__users:{[FREE]:{is_pro:false,email:'free@example.com',estimate_count:0},[PRO]:{is_pro:true,email:'pro@example.com',estimate_count:0}},__crm_members:[{user_id:PRO,role:'owner'}],
 __crm_leads:[{id:'L001',business:'Moody Plumbing Inc',trade:'Plumbing, Septic',city:'Davie',do_not_contact:false},{id:'L002',business:'Roofing van (name unknown)',trade:'Roofing'},{id:'L003',business:'No Thanks LLC',trade:'HVAC',do_not_contact:true}],
 __contractor_pages:[{user_id:'x',slug:'moody-plumbing'}],__estimates:[{id:J1,user_id:FREE,job_id:null,status:'sent'},{id:J2,user_id:FREE,job_id:J1,status:'sent'},{id:'55555555-5555-5555-5555-555555555555',user_id:PRO,job_id:null,status:'sent'}]}));
const port=43500+Math.floor(Math.random()*300),B=`http://localhost:${port}`,db=()=>JSON.parse(fs.readFileSync(DB,'utf8'));
const api=async(m,p,b,tok,ip='203.0.113.7',o='https://even-os.com')=>{const r=await fetch(B+p,{method:m,headers:{'content-type':'application/json',origin:o,'x-forwarded-for':ip,'user-agent':'T',...(tok?{authorization:'Bearer '+tok}:{})},body:b?JSON.stringify(b):undefined});return {s:r.status,b:await r.json().catch(()=>({}))};};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
  const p=spawn(process.execPath,[path.join(__dirname,'helpers','scope-cache-server.js')],{env:{...process.env,FAKE_DB:DB,FAKE_LOG:LOG,PORT:String(port),QUOTE_EMAIL_ENABLED:'1',RESEND_API_KEY:'k',NOTIFY_FROM_EMAIL:'x@even-os.com'},stdio:['ignore','pipe','pipe']});
  await new Promise((res,rej)=>{p.stdout.on('data',d=>{if(/running on port/.test(d))res();});p.on('exit',c=>rej(new Error('exit '+c)));});
  try{
    let r=await api('POST','/api/admin/preview',{lead_id:'L001'},'tok-free');check('only the admin can make a page with a company name on it',r.s===403);
    r=await api('POST','/api/admin/preview',{lead_id:'L001'},'tok-pro');const tk=r.b.preview&&r.b.preview.token;
    check('admin makes one from the lead',r.s===200&&/^moody-plumbing-[0-9a-f]{6}$/.test(tk)&&r.b.preview.trades.join()==='Plumbing',JSON.stringify(r.b));
    r=await api('POST','/api/admin/preview',{lead_id:'L001'},'tok-pro');check('asking again gives the same page',r.b.preview.token===tk);
    check('no name, or do not contact: refused',(await api('POST','/api/admin/preview',{lead_id:'L002'},'tok-pro')).b.error.code==='no_name'&&(await api('POST','/api/admin/preview',{lead_id:'L003'},'tok-pro')).b.error.code==='do_not_contact');
    r=await api('GET','/api/preview/'+tk);await sleep(80);check('he opens it: his name, marked preview, counted',r.b.preview===true&&r.b.company==='Moody Plumbing Inc'&&r.b.city==='Davie'&&db().__quote_previews[0].views===1&&!/L001|lead/.test(JSON.stringify(r.b)),JSON.stringify(r.b));
    await api('GET','/api/preview/'+tk+'?mine=1');await sleep(80);check("our own look isn't counted",db().__quote_previews[0].views===1);
    r=await api('POST','/api/quote-request',{slug:tk,name:'A',phone:'9545550100',city:'Davie',description:'Plumbing: Water heater.',trade:'Plumbing'},null,'203.0.113.8');check('a preview takes no real requests',r.s===404,JSON.stringify(r));
    check('claiming needs an account',(await api('POST',`/api/preview/${tk}/claim`)).s===401);
    r=await api('POST',`/api/preview/${tk}/claim`,null,'tok-free');check('Make this mine: a live page, next free address',r.s===200&&r.b.page.slug==='moody-plumbing-2'&&r.b.page.company==='Moody Plumbing Inc',JSON.stringify(r));
    r=await api('GET','/api/q/moody-plumbing-2');check('and it works',r.s===200);
    r=await api('POST',`/api/preview/${tk}/claim`,null,'tok-free');check('claiming twice changes nothing',r.s===200&&r.b.existing===true);
    check("somebody else can't take it after",(await api('POST',`/api/preview/${tk}/claim`,null,'tok-pro')).s===409);

    const P={lang:'en',company:'Moody Plumbing Inc',client:'Ana',job:'Water heater, Davie',price:2266,priceText:'$2,266.00',scopeRows:[{category:'Plumbing',items:['50 gallon heater']}],exclusions:['Drywall'],assumptions:[],payment:'50% deposit',validity:'Price valid for 30 days.',accent:'#1F5FA8',overhead:12,secret:'cost 1500'};
    check('approval link needs an account',(await api('POST','/api/proposals',{proposal:P})).s===401);
    check('no price or no company: refused',(await api('POST','/api/proposals',{proposal:{...P,price:0}},'tok-free')).s===400&&(await api('POST','/api/proposals',{proposal:{...P,company:''}},'tok-free')).s===400);
    r=await api('POST','/api/proposals',{proposal:P,estimate_id:J2},'tok-free');const a1=r.b.url.split('/a/')[1];
    r=await api('POST','/api/proposals',{proposal:{...P,priceText:'$2,400.00',price:2400},estimate_id:J2},'tok-free');const a2=r.b.url.split('/a/')[1];
    r=await api('GET','/api/proposals/'+a1);check('a new link retires the old one',r.b.state==='replaced',r.b.state);
    r=await api('GET','/api/proposals/'+a2);check('client sees the proposal and nothing internal',r.b.state==='open'&&r.b.proposal.priceText==='$2,400.00'&&!/secret|overhead|user_id|1500/.test(JSON.stringify(r.b)),JSON.stringify(r.b));
    check('the customer gets it in plain words, with the exact line kept',r.b.proposal.plain&&r.b.proposal.plain.title==='New water heater'&&r.b.proposal.plain.parts[0].items[0]==='50 gallon heater'&&r.b.proposal.plain.out[0].what==='Wall repair',JSON.stringify(r.b.proposal.plain));
    { const sent=fs.readFileSync(LOG,'utf8').split('\n').filter(x=>x.startsWith('anthropic-plain ')).join(); check('no name, address or price goes to the model',sent.length>50&&!/Ana|Moody|Davie|2,400|2,266|1500/.test(sent),sent.slice(0,300)); }
    check('retired link cannot be approved',(await api('POST',`/api/proposals/${a1}/approve`,{name:'Ana'},null,'203.0.113.20')).s===409);
    check('a name is required',(await api('POST',`/api/proposals/${a2}/approve`,{name:' '},null,'203.0.113.21')).s===400);
    check('another website cannot approve',(await api('POST',`/api/proposals/${a2}/approve`,{name:'Ana'},null,'203.0.113.22','https://evil.example')).s===403);
    r=await api('POST',`/api/proposals/${a2}/approve`,{name:'Ana Lopez'},null,'203.0.113.23');await sleep(250);let d=db();
    check('approved: whole job marked Won, nobody else touched',r.b.ok&&d.__estimates.filter(x=>x.user_id===FREE).every(x=>x.status==='won')&&d.__estimates.find(x=>x.user_id===PRO).status==='sent',JSON.stringify(d.__estimates));
    const mail=fs.readFileSync(LOG,'utf8').split('\n').filter(x=>x.startsWith('email '));check('the contractor gets the email',mail.some(m=>/free@example\.com/.test(m)&&/Approved: Ana Lopez/.test(m)),mail.join());
    r=await api('POST',`/api/proposals/${a2}/approve`,{name:'Somebody Else'},null,'203.0.113.24');check('approving again keeps the first name',r.b.approvedName==='Ana Lopez');
    r=await api('POST','/api/proposals',{proposal:P,estimate_id:'55555555-5555-5555-5555-555555555555'},'tok-free');check("a link can't be tied to somebody else's job",db().__proposal_links.slice(-1)[0].job_id===null);
    d=db();d.__proposal_links.slice(-1)[0].expires_at='2026-01-01T00:00:00Z';fs.writeFileSync(DB,JSON.stringify(d));check('expired price cannot be approved',(await api('POST',`/api/proposals/${r.b.url.split('/a/')[1]}/approve`,{name:'Ana'},null,'203.0.113.25')).b.error.code==='expired');
  }finally{p.kill();}
  check('trades read from the CRM wording',L.tradesFrom('HVAC, Refrigeration, Building Controls').join()==='HVAC'&&L.tradesFrom('').join()==='General Contractor');
  { const W=require('../lib/plainproposal'), p={lang:'en',scopeRows:[{category:'Electrical',items:['200A panel','10 breakers']},{category:'Labor',items:['Run conduit, electrician share','Run conduit, helper share','Haul off']}],exclusions:['Fire alarm panel beyond the 20A circuit.'],assumptions:['Trench up to 20 ft.']};
    const J=(x={})=>JSON.stringify({title:'New panel',summary:'We replace your panel.',parts:[{title:'New panel',text:'With 10 breakers.',w:[1,2,3,4,5]}],out:[{x:1,what:'Fire alarm system',note:''}],know:[{a:1,text:'The trench is up to 20 ft.'}],...x}), g=W.parse(J(),p);
    check('plain words: same lines, shares merged',g.parts[0].items.join('|')==='200A panel|10 breakers|Run conduit|Haul off'&&g.know[0]==='The trench is up to 20 ft.',JSON.stringify(g));
    check('a number that is not in the work is refused',W.parse(J({parts:[{title:'New panel',text:'With 12 breakers.',w:[1,2,3,4,5]}]}),p)===null);
    check('no warranties or prices get added',W.parse(J({summary:'Includes a 1 year warranty.'}),p)===null&&W.parse(J({title:'Only $5'}),p)===null);
    check('a dropped line still shows; too many dropped is refused',W.parse(J({parts:[{title:'New panel',text:'',w:[1,2,3,4]}].map(x=>({...x,text:'New and tested.'}))}),p).parts.slice(-1)[0].items[0]==='Haul off'&&W.parse(J({parts:[{title:'A',text:'B',w:[1]}]}),p)===null);
    check('a left-out item can never disappear',W.parse(J({out:[]}),p).out[0].what==='Fire alarm panel beyond the 20A circuit.'&&W.parse(J({know:[{a:1,text:'Up to 99 ft.'}]}),p).know[0]==='Trench up to 20 ft.');
    check('unreadable answer: the contractor wording shows',W.parse('sorry',p)===null); }
  const root=f=>fs.readFileSync(path.join(__dirname,'..',f),'utf8'),q=root('q.html'),a=root('a.html'),h=root('index.html'),t=root('netlify.toml');
  check('pages are not searchable, routes exist',/noindex/.test(q)&&/noindex/.test(a)&&/from = "\/p\/\*"/.test(t)&&/from = "\/a\/\*"/.test(t));
  check('preview and sample never send a request',q.indexOf('if(page.preview||page.sample){')>0&&q.indexOf('if(page.preview||page.sample){')<q.indexOf('/api/quote-request`'));
  check('EN and ES, no em dashes',/Make this mine/.test(q)&&/Quiero esta página/.test(q)&&/Approve this proposal/.test(a)&&/Aprobar esta propuesta/.test(a)&&!a.includes('—')&&!q.includes('—'));
  { const src=a.slice(a.indexOf('const T={'),a.indexOf('let P=null'))+a.slice(a.indexOf('function schedule('),a.indexOf('function approved(')), sch=(lang,t,v)=>new Function(src+`const L=T['${lang}'];return schedule(${JSON.stringify(t)},${v});`)();
    const e=sch('en','30% deposit to schedule, 40% at rough-in completion, 30% upon final walkthrough.',5925), s2=sch('es','30% de depósito para agendar, 40% al terminar la instalación inicial, 30% al terminar.',5925);
    check('payment steps add up to the price and read right',e.map(x=>x.join(' ')).join('|')==='To get on the schedule 1778|After the rough-in 2370|When the job is done 1777'&&s2.map(x=>x[1]).join()==='1778,2370,1777'&&s2[2][0]==='Al terminar el trabajo',JSON.stringify([e,s2]));
    check('odd payment words stay as written',sch('en','Net 15 after completion',100)===null&&sch('en','50% now, 20% later',100)===null); }
  check('approval page never says Even',!/\bEven\b/.test(a.replace(/<script>[\s\S]*<\/script>/,'')));
  check('app: approval, claim and QR are wired',/sendForApproval\(this\)/.test(h)&&/startClaim\(\);/.test(h)&&/if\(!d\.existing\) showTwoPaths\(\)/.test(h)&&/downloadQr\(this\)/.test(h));
  console.log(`\n${pass} passed, ${fail} failed`);process.exit(fail?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
