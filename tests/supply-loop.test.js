// The supply house loop (founder 2027-01-01): Even sends the list, the counter hits Reply,
// the quote lands on the job. Real server, database, Resend and AI mocked.
const fs=require('fs'),os=require('os'),path=require('path'),crypto=require('crypto'),{spawn}=require('child_process');
let pass=0,fail=0;const check=(n,c,d)=>{c?(pass++,console.log(`  PASS  ${n}`)):(fail++,console.log(`  FAIL  ${n}\n         ${d}`))};
const S=require('../lib/supplyloop'),html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
const EST='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',PRO='22222222-2222-2222-2222-222222222222',SECRET='whsec_'+Buffer.from('supersecretkey').toString('base64');
const L=[{d:'1/2 in elbow',qty:10,unit:'pieces',u:'ea'},{d:'PEX 100 ft',qty:2,unit:'rolls',u:'roll'}];
const body={estimate_id:EST,shop:{name:'Davie Counter',rep_name:'Joe',email:'Joe@Counter.com'},lines:L,job:'1 Main St, Davie',number:'E-1',lang:'en'};
// Pure parts.
const lines=S.cleanRequest(body).lines;
check('bad requests are refused',!S.cleanRequest({...body,estimate_id:'x'})&&!S.cleanRequest({...body,lines:[]})&&!S.cleanRequest({...body,shop:{name:'A',email:'a@b.com, c@d.com'}})&&!S.cleanRequest({...body,shop:{name:'A',email:'a@b.com>\nBcc: x@y.com'}}));
const r=S.readItems('{"items":[{"n":1,"price":3,"same_unit":false,"unit":"box"},{"n":1,"price":9},{"n":2,"price":-4},{"n":2,"price":"5"},{"n":3,"price":1}],"extra":""}',lines);
check('only real prices on real lines, each once; a different unit is marked',r.items.length===1&&r.items[0].price===3&&r.items[0].same===false,JSON.stringify(r));
check('garbage reads as nothing',S.readItems('sorry',lines)===null);
check('our own list quoted under the reply is hidden',S.newPart('Elbows 12.50\n\nOn Fri, Jan 1, 2027 at 9:00 AM Acme wrote:\n> 1. elbow')==='Elbows 12.50'&&S.newPart('> only quoted')==='> only quoted');
check('out-of-office and bounces are not quotes',S.isAuto({'Auto-Submitted':'auto-replied'},'a@b.com')&&S.isAuto({},'MAILER-DAEMON@x.com')&&!S.isAuto({'auto-submitted':'no'},'a@b.com'));
{ const fn=n=>{const i=html.indexOf(`function ${n}(`);return html.slice(i,html.indexOf('\n}',i)+2);},m=new Function(fn('supplyMatch')+';return supplyMatch')();
  const clean=t=>t.replace(/ \(incl.*/,''),o=m({lines:L,read:{items:[{n:1,price:5},{n:2,price:6}]}},[{i:4,l:{description:'PEX 100 ft (incl. 10% waste)'}},{i:7,l:{description:'Other'}}],clean);
  check('prices land on the same material even if the bid changed',Object.keys(o).join()==='4'&&o[4].price===6,JSON.stringify(o)); 
  const mg=new Function(fn('profitAt')+fn('marginOf')+';return {profitAt,marginOf}')(),d={totalBid:122,profit:{pct:22,amount:22}};
  check('22% markup is an 18% margin, and both follow his own price',mg.profitAt(d).pct===22&&mg.marginOf(d)===18&&mg.profitAt(d,200).pct===100&&mg.marginOf(d,200)===50); }
(async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'even-sl-')),DB=path.join(dir,'db.json'),LOG=path.join(dir,'log.txt');fs.writeFileSync(LOG,'');
  const db=()=>JSON.parse(fs.readFileSync(DB,'utf8')),put=f=>{const d=db();f(d);fs.writeFileSync(DB,JSON.stringify(d));},mails=()=>fs.readFileSync(LOG,'utf8').split('\n').filter(x=>x.startsWith('email ')).map(x=>JSON.parse(x.slice(6)));
  fs.writeFileSync(DB,JSON.stringify({__users:{'11111111-1111-1111-1111-111111111111':{is_pro:false,email:'f@example.com'},[PRO]:{is_pro:true,email:'pro@example.com',prefs:{}},'33333333-3333-3333-3333-333333333333':{is_pro:true,email:'pro2@example.com',prefs:{biz:{company:'Other Co'}}}},__estimates:[{id:EST,user_id:PRO,job_id:null}]}));
  const port=44300+Math.floor(Math.random()*300),base=`http://localhost:${port}`;
  const p=spawn(process.execPath,[path.join(__dirname,'helpers','scope-cache-server.js')],{env:{...process.env,FAKE_DB:DB,FAKE_LOG:LOG,PORT:String(port),RATE_LIMIT_SCALE:'50',QUOTE_EMAIL_ENABLED:'1',RESEND_API_KEY:'k',NOTIFY_FROM_EMAIL:'Even <hello@even-os.com>',SUPPLY_REPLY_DOMAIN:'reply.even-os.com',RESEND_WEBHOOK_SECRET:SECRET},stdio:['ignore','pipe','inherit']});
  await new Promise((res,rej)=>{p.stdout.on('data',x=>{if(/running on port/.test(x))res();});p.on('exit',c=>rej(new Error('exit '+c)));});
  const api=async(u,b,tok)=>{const q=await fetch(base+u,{method:b?'POST':'GET',headers:{'content-type':'application/json',origin:'https://even-os.com',...(tok?{authorization:'Bearer '+tok}:{})},body:b?JSON.stringify(b):undefined});return {s:q.status,b:await q.json().catch(()=>({}))};};
  const hook=async(data,bad)=>{const raw=JSON.stringify({type:'email.received',data}),id='msg_1',ts=Math.floor(Date.now()/1000)-(bad==='old'?900:0),sig=crypto.createHmac('sha256',Buffer.from('supersecretkey')).update(`${id}.${ts}.${raw}`).digest('base64');
    return (await fetch(base+'/webhook/supply-reply',{method:'POST',headers:{'content-type':'application/json','svix-id':id,'svix-timestamp':String(ts),'svix-signature':'v1,'+(bad==='sig'?Buffer.alloc(32).toString('base64'):sig)},body:raw})).status;};
  const until=async f=>{for(let i=0;i<60;i++){if(f())return true;await new Promise(r=>setTimeout(r,50));}return false;};
  try{
    check('signed out, free and someone else\'s job are refused',(await api('/api/supply/send',body)).s===401&&(await api('/api/supply/send',body,'tok-free')).s===402&&(await api('/api/supply/send',body,'tok-pro2')).s===404);
    check('no company name: asks for it, sends nothing',(await api('/api/supply/send',body,'tok-pro')).b.error?.code==='business'&&!mails().length);
    put(d=>{d.__users[PRO].prefs={biz:{company:'Acme "Plumbing", LLC',phone:'954-555-0100'}};});
    fs.writeFileSync(LOG+'.no-email','1'); const down=await api('/api/supply/send',body,'tok-pro'); fs.unlinkSync(LOG+'.no-email');
    check("email down: says it didn't send and the job doesn't claim it did",down.s===502&&!(db().__supply_requests||[]).length,JSON.stringify(down));
    const s=await api('/api/supply/send',body,'tok-pro'),m=mails()[0]||{},tok=(/^quote-([0-9a-f]{24})@reply\.even-os\.com$/.exec(m.reply_to)||[])[1];
    check('the list goes out under his company, copies him, replies come to the job',s.s===200&&tok&&m.to.join()==='joe@counter.com'&&m.cc.join()==='pro@example.com'&&/^"Acme Plumbing LLC \(Even\)" <hello@even-os\.com>$/.test(m.from),JSON.stringify(m));
    check('the browser never sees the reply token',!JSON.stringify(s.b).includes(tok));
    const inbox=(id,x)=>{put(d=>{(d.__inbox=d.__inbox||{})[id]={from:'Joe <joe@counter.com>',headers:{},...x};});return {email_id:id,to:[`Acme <quote-${tok}@reply.even-os.com>`],from:'joe@counter.com'};};
    const ev=inbox('mail-0001',{text:'Elbows 12.50, no PEX\n\nOn Fri, Jan 1, 2027 Acme wrote:\n> list',attachments:[{filename:'quote.pdf',content_type:'application/pdf',size:20000},{filename:'logo.png',content_type:'image/png',size:900},{filename:'x.exe',content_type:'application/octet-stream',size:20000}]});
    check('a forged or old webhook is refused',await hook(ev,'sig')===401&&await hook(ev,'old')===401&&db().__supply_requests[0].status==='sent');
    const ooo=inbox('mail-0000',{text:'I am out until Monday',headers:{'auto-submitted':'auto-replied'}}); await hook(ooo); await until(()=>mails().length>=2);
    check('out of office: he hears about it, still waiting',db().__supply_requests[0].status==='sent'&&/^Automatic reply/.test(mails()[1]?.subject||''),JSON.stringify(mails()));
    const st=await hook(ev); await until(()=>mails().length>=3);
    const v=(await api('/api/supply?job='+EST,null,'tok-pro')).b.requests[0],f=mails()[2]||{};
    check('the quote lands on the job with prices read',st===200&&v.status==='replied'&&v.text==='Elbows 12.50, no PEX'&&v.read.items.length===2&&v.read.items[0].price===12.5&&v.read.items[1].stock===false&&v.files.join()==='quote.pdf',JSON.stringify(v));
    check('he gets the email with their file and what did not come through',f.to?.join()==='pro@example.com'&&f.subject==='Your quote is in: Davie Counter'&&f.hasAttachment&&f.reply_to==='joe@counter.com',JSON.stringify(f));
    check('the AI read the PDF and the message',/"type":"document"/.test(fs.readFileSync(LOG,'utf8').split('\n').find(x=>x.startsWith('anthropic-supply'))||''));
    await hook(ev); await new Promise(r=>setTimeout(r,200));
    check('the same mail twice counts once',mails().length===3);
    await hook(inbox('mail-0002',{text:'Got it, thanks'})); await until(()=>mails().length>=4);
    const v2=(await api('/api/supply?job='+EST,null,'tok-pro')).b.requests[0];
    check('"thanks" later does not wipe the prices',v2.read.items.length===2&&v2.read_state==='done'&&v2.files.length===1);
    check('only he can see it or open the file',!(await api('/api/supply?job='+EST,null,'tok-pro2')).b.requests.length&&(await api(`/api/supply/file/${v.id}/0`,null,'tok-pro2')).s===404&&(await api(`/api/supply/file/${v.id}/0`,null,'tok-pro')).s===200);
    put(d=>{for(let i=0;i<30;i++) d.__supply_requests.push({id:'z'+i,user_id:PRO,job_id:'q',sent_at:new Date().toISOString()});});
    check('a daily limit on lists',(await api('/api/supply/send',body,'tok-pro')).b.error?.code==='daily_limit');
  }finally{p.kill();}
  console.log(`\n${pass} passed, ${fail} failed`);process.exit(fail?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
