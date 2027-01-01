// The left-out check (founder 2027-01-01): what the price leaves out, what each item would
// add, and the questions nobody had an answer to yet. Code prices, contractor only.
const fs=require('fs'),os=require('os'),path=require('path'),{spawn}=require('child_process');
let pass=0,fail=0;const check=(n,c,d)=>{c?(pass++,console.log(`  PASS  ${n}`)):(fail++,console.log(`  FAIL  ${n}\n         ${d}`))};
const X=require('../lib/leftout'),PIPE=require('../lib/pipeline').loadPipeline(),html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
const md={materials:[{category:'Electrical - Lighting',item:'2x4 LED troffer',unit:'each',low:1,mid:100,high:1,tier:'pro'}],labor:[{trade:'Electricians',low:1,mid:30,high:1}],permits:[]};
const cat=PIPE.buildCatalog(md,null,{}), s={marketAdj:1,laborMult:2,laborRate:null,oh:10,profit:20,cushion:5,lang:'en'};
const body={mode:'review',lang:'en',trade:'Electrical',location:'Davie',client:'Ana Lopez',lines:[{n:0,category:'Electrical',description:'Panel',qty:1,unit:'ea',total:3000},{n:2,category:'Labor',description:'Install 21 lights',qty:20,unit:'hr',total:1200}],
  conditions:['Owner supplies all lights.','Slab on grade.'],items:[{text:'Supply of light fixtures.'},{text:'Drywall patching.'},{text:'City water shutoff.'}],open:[{question:'Who buys the lights?',options:['Customer','Contractor']}]};
const r=X.cleanRequest(body), ask=X.prompt(r);
check('the prompt has the work, not the money or the customer',/21 lights/.test(ask)&&/Q1 Who buys/.test(ask)&&!/3000|1200|Ana/.test(ask),ask);
check('bad requests are refused',!X.cleanRequest({...body,mode:'x'})&&!X.cleanRequest({...body,lines:[]})&&!X.cleanRequest({...body,mode:'price'})&&!X.cleanRequest({...body,mode:'decide'}));
let o=X.build({items:[{x:1,lineItems:[{type:'material',ref:'M1',qty:21,description:'LED lights'}],drops:[1]},{x:2,needs:'How many square feet?',needs_es:'¿Cuántos pies cuadrados?',lineItems:[]},{x:3,needs:'',lineItems:[]}],open:[{q:1,assumes:1}]},r,PIPE,cat,s);
check('priced from the catalog by code',o.items[0].direct===2100&&!o.items[0].guess&&o.items[0].lines.length===1&&o.items[0].drops[0]==='Owner supplies all lights.',JSON.stringify(o.items[0]));
check('no size: it asks instead of guessing',o.items[1].direct===0&&o.items[1].needs==='How many square feet?'&&o.items[2].needs==='');
check('which answer the price uses now',o.open[0].assumes===0);
o=X.build({items:[{x:2,lineItems:[{type:'other',category:'Drywall',description:'Patch',qty:2,unit:'ea',unitCost:150}]}],open:[]},r,PIPE,cat,s);
check("a price that isn't from our data is flagged",o.items[1].guess===true&&o.items[1].direct===300);
const d=X.cleanRequest({...body,mode:'decide',question:'Who buys the lights?',answer:'Contractor'});
o=X.build({remove:[],lineItems:[{type:'material',ref:'M1',qty:21}],covers:[1],drops:[1]},d,PIPE,cat,s);
check('a decision adds its lines and clears what it covers',o.direct===2100&&o.covers[0]==='Supply of light fixtures.'&&o.leftOut==='',JSON.stringify(o));
o=X.build({remove:['N2',9],lineItems:[],covers:[],drops:[],left_out:'Light installation.'},d,PIPE,cat,s);
check('a decision can take work out, only lines that exist',o.direct===-1200&&o.remove.join()==='2'&&o.leftOut==='Light installation.');
check('one answer never empties the job; garbage is refused',X.build({remove:[0,2],lineItems:[]},d,PIPE,cat,s)===null&&X.build('x',r,PIPE,cat,s)===null&&X.build({items:[]},r,PIPE,cat,s)===null);

// The app's side: what the customer's proposal says after changes.
{ const a=html.indexOf('//  CLIENT PROPOSAL'),b=html.indexOf('function renderProposalPreview(){');
  const env={_finalBid:null,_proposalDetail:'full'},api=new Function('window','localStorage','currentUser','fmt','savePrefs','liveProposalUpdate',html.slice(a,b)+';return {buildClientProposal,proposalView,loBid,paymentSplits:null};')(env,{getItem:()=>null,setItem(){}},null,n=>'$'+Number(n).toFixed(2),()=>{},()=>{});
  const est=rv=>({totalBid:5000,overhead:{pct:10},contingency:{pct:5},profit:{pct:20},lineItems:[{category:'Electrical',description:'Panel',total:3000}],assumptions:['Owner supplies all lights.','Slab on grade.'],exclusions:['Supply of light fixtures.','Drywall patching.'],review:rv});
  const P=(rv,l)=>api.buildClientProposal(est(rv),{},l||'en'), T='Supply of light fixtures.';
  check('nothing changed: every left-out item shows, no prices',P().exclusions.length===2&&P({items:[{text:T,direct:2100}],open:[]}).adds.length===0);
  check('he shows a price: his overhead, cushion and profit are in it',P({items:[{text:T,direct:2100,share:true}]}).adds[0].price==='$2,898'&&/Can be added for \$2,898\./.test(api.proposalView(P({items:[{text:T,direct:2100,share:true}]})).out[0].note));
  let p=P({items:[{text:T,direct:2100,share:true,in:{id:'a'},drops:['Owner supplies all lights.']}]});
  check('added to the price: gone from Not included, and so is the old condition',p.exclusions.join()==='Drywall patching.'&&p.assumptions.join()==='Slab on grade.'&&!p.adds.length,JSON.stringify(p));
  p=P({items:[],open:[{question:'q',patch:{covers:[T],drops:[],leftOut:'Exit signs.'}}]});
  check('a decision updates Not included both ways',p.exclusions.join('|')==='Drywall patching.|Exit signs.'); }
// Not sure yet.
{ const fn=n=>{const i=html.indexOf(`function ${n}(`);return html.slice(i,html.indexOf('\n}',i)+2);},rx=html.match(/const UNSURE_RE=.*\n/)[0];
  const f=new Function('appLang',rx+fn('buildChipOptions')+fn('openQuestions')+';return openQuestions;')('en');
  const q=f([{question:'Who buys the lights?',options:['Customer','Contractor','Not sure']},{question:'Floor?',options:['1','2']},{question:'Skipped?',options:['A','B']}],{'Who buys the lights?':'Not sure yet','Floor?':'2'});
  check('not sure and skipped questions wait, answered ones do not',q.map(x=>x.question).join('|')==='Who buys the lights?|Skipped?'&&q[0].options.join()==='Customer,Contractor',JSON.stringify(q));
  check('both languages send the same words',/\/\^\(not sure yet\|aún no sé\)\$\/i\.test\(String\(a\)\.trim\(\)\)\?UNSURE_SENT:a/.test(html)); }
// Real server, database mocked.
(async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'even-lo-')),DB=path.join(dir,'db.json'),LOG=path.join(dir,'log.txt');fs.writeFileSync(LOG,'');
  fs.writeFileSync(DB,JSON.stringify({__users:{'11111111-1111-1111-1111-111111111111':{is_pro:false,email:'f@example.com',estimate_count:0},'22222222-2222-2222-2222-222222222222':{is_pro:true,email:'p@example.com',estimate_count:0}}}));
  const port=43900+Math.floor(Math.random()*300),p=spawn(process.execPath,[path.join(__dirname,'helpers','scope-cache-server.js')],{env:{...process.env,FAKE_DB:DB,FAKE_LOG:LOG,PORT:String(port)},stdio:['ignore','pipe','inherit']});
  await new Promise((res,rej)=>{p.stdout.on('data',x=>{if(/running on port/.test(x))res();});p.on('exit',c=>rej(new Error('exit '+c)));});
  const api=async(u,b,tok)=>{const q=await fetch(`http://localhost:${port}${u}`,{method:'POST',headers:{'content-type':'application/json',origin:'https://even-os.com',...(tok?{authorization:'Bearer '+tok}:{})},body:JSON.stringify(b)});return {s:q.status,b:await q.json().catch(()=>({}))};};
  try{
    check('signed out: no. Free: Pro window. Junk: refused',(await api('/api/left-out',body)).s===401&&(await api('/api/left-out',body,'tok-free')).s===402&&(await api('/api/left-out',{mode:'review'},'tok-pro')).s===400);
    const q=await api('/api/left-out',body,'tok-pro'), log=fs.readFileSync(LOG,'utf8').split('\n').find(x=>x.startsWith('anthropic-leftout '))||'';
    check('Pro: priced through the real server',q.s===200&&q.b.items[0].direct===200&&q.b.items[0].guess===true&&q.b.items.length===3,JSON.stringify(q)+log.slice(0,300));
    check("the customer's name never leaves",log&&!/Ana Lopez/.test(log));
    const P={lang:'en',company:'Acme',price:10,priceText:'$10.00',scopeRows:[{category:'Plumbing',items:['50 gallon heater']}],exclusions:['Drywall'],assumptions:[]};
    const a=await api('/api/proposals/plain',{proposal:P},'tok-free'),b=await api('/api/proposals',{proposal:P},'tok-free'),n=fs.readFileSync(LOG,'utf8').split('\n').filter(x=>x.startsWith('anthropic-plain ')).length;
    check('the PDF and the link use the same words, written once',a.s===200&&a.b.plain.title==='New water heater'&&b.s===200&&n===1,JSON.stringify([a,b,n]));
  }finally{p.kill();}
  console.log(`\n${pass} passed, ${fail} failed`);process.exit(fail?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
