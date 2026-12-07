// Admin "Add from photo" (founder 2026-12-06): a crm_members login sends a truck photo,
// the server reads it with the light model and returns the details for the Add-lead form.
// Acceptance: only an admin login can use it (no login 401, signed-in non-admin 403);
// bad input is refused before any AI call; the answer comes back cleaned (phone formatted,
// second phone + services in notes); the photo is never stored; the admin page wires it up.
const fs=require('fs'),os=require('os'),path=require('path'),{spawn}=require('child_process');
let pass=0,fail=0;
const check=(n,c,d)=>{c?(pass++,console.log(`  PASS  ${n}`)):(fail++,console.log(`  FAIL  ${n}\n         ${d}`))};
const root=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
const LP=require('../lib/leadphoto');

// pure parsing
const a=LP.parseLead('Here: {"business":"Bob\'s Electric","phone":"+1 (305) 555-1212","trade":"electrical","readable":true}');
check('parse: phone formatted (305) 555-1212',a&&a.phone==='(305) 555-1212',JSON.stringify(a));
check('parse: business kept',a&&a.business==="Bob's Electric",JSON.stringify(a));
check('parse: garbage -> null',LP.parseLead('no json here')===null,'');
check('parse: nothing readable flagged',LP.parseLead('{"business":null,"phone":null,"readable":true}').readable===false,'');
check('parse: model says unreadable',LP.parseLead('{"business":"X","readable":false}').readable===false,'');
check('images: wrong type dropped, max 4',LP.cleanImages([{media_type:'image/gif',data:'A'.repeat(200)},...Array(6).fill({media_type:'image/jpeg',data:'A'.repeat(200)})]).length===4,'');
check('images: tiny or non-base64 dropped',LP.cleanImages([{media_type:'image/jpeg',data:'abc'},{media_type:'image/png',data:'<script>'.repeat(40)}]).length===0,'');

// end to end against the real server
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'even-leadphoto-'));
const DB=path.join(dir,'db.json'),LOG=path.join(dir,'log.txt');fs.writeFileSync(LOG,'');
fs.writeFileSync(DB,JSON.stringify({__crm_members:[{user_id:'22222222-2222-2222-2222-222222222222',role:'owner'}]}));
const port=42500+Math.floor(Math.random()*300);
const img={media_type:'image/jpeg',data:'QUFB'.repeat(100)};
(async()=>{
  const p=spawn(process.execPath,[path.join(__dirname,'helpers','scope-cache-server.js')],{env:{...process.env,FAKE_DB:DB,FAKE_LOG:LOG,PORT:String(port),USAGE_HASH_SECRET:'h'},stdio:['ignore','pipe','pipe']});
  await new Promise((res,rej)=>{p.stdout.on('data',d=>{if(/running on port/.test(d))res();});p.on('exit',c=>rej(new Error('exit '+c)));});
  const post=(body,tok)=>fetch(`http://localhost:${port}/api/admin/lead-from-photo`,{method:'POST',headers:{'content-type':'application/json',origin:'https://even-os.com',...(tok?{authorization:'Bearer '+tok}:{})},body:JSON.stringify(body)});
  try{
    let r=await post({images:[img]});
    check('no login -> 401',r.status===401,r.status);
    r=await post({images:[img]},'tok-free');
    check('signed in but not an admin -> 403',r.status===403,r.status);
    r=await fetch(`http://localhost:${port}/api/admin/lead-from-photo`,{method:'POST',headers:{'content-type':'application/json',origin:'https://evil.example',authorization:'Bearer tok-pro'},body:JSON.stringify({images:[img]})});
    check('other website -> 403',r.status===403,r.status);
    r=await post({images:[{media_type:'image/gif',data:'x'}]},'tok-pro');
    check('admin, no valid image -> 400',r.status===400,r.status);
    check('no AI call before those checks pass',!fs.readFileSync(LOG,'utf8').includes('anthropic'),fs.readFileSync(LOG,'utf8'));
    r=await post({images:[img,img]},'tok-pro'); const j=await r.json();
    check('admin -> 200 with the lead',r.status===200&&j.lead&&j.lead.business==='Acme Plumbing LLC',JSON.stringify(j));
    check('phone formatted',j.lead&&j.lead.phone==='(954) 555-0123',j.lead&&j.lead.phone);
    check('license, city, trade read',j.lead&&j.lead.license==='CFC1234567'&&j.lead.city==='Davie'&&j.lead.trade==='plumbing',JSON.stringify(j.lead));
    check('second phone + services go in notes',j.lead&&/\(305\) 555-0199/.test(j.lead.notes)&&/Repipes/.test(j.lead.notes),j.lead&&j.lead.notes);
    const L=fs.readFileSync(LOG,'utf8');
    check('both photos sent in one AI call',/anthropic-leadphoto 2/.test(L),L);
    check('photo not stored anywhere',!/storage|db crm_leads/.test(L)&&!JSON.stringify(JSON.parse(fs.readFileSync(DB,'utf8'))).includes('QUFB'),'');
  }finally{p.kill();}
  // admin page wiring
  const adm=root('admin/index.html');
  check('admin: Add from photo button (camera/photos, up to 4)',/id="l-photo"[^>]*accept="image\/\*"[^>]*multiple/.test(adm)&&/slice\(0, 4\)/.test(adm),'');
  check('admin: photos shrunk to 1600px JPEG before sending',/1600 \/ Math\.max/.test(adm)&&/image\/jpeg', 0\.85/.test(adm),'');
  check('admin: sends the login token to the server route',/\/api\/admin\/lead-from-photo/.test(adm)&&/Bearer ' \+ \(session && session\.access_token\)/.test(adm),'');
  check('admin: duplicate warning by phone or name',/function dupeOf/.test(adm)&&/Already in the CRM/.test(adm),'');
  check('admin: form opens filled in, founder saves it (no auto-save)',/leadForm\(\{ stage: 'New', business: L\.business/.test(adm),'');
  console.log(`\n──────────────\n${pass} passed, ${fail} failed\n`);process.exit(fail?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
