// QXO account connection (lib/qxo.js + server.js routes), QXO itself faked.
// Response shapes copied from developers.qxo.com reference, 2026-12-22.
const crypto=require('crypto'),fs=require('fs'),path=require('path');
const {createQxo,cleanPrices,dropPrices,cleanCart}=require('../lib/qxo');
let pass=0,fail=0;
const check=(n,c,d)=>{c?(pass++,console.log(`  PASS  ${n}`)):(fail++,console.log(`  FAIL  ${n}\n         ${d}`))};
const code=async p=>{try{await p;return 'ok';}catch(e){return e.code||e.message;}};
const A='11111111-1111-1111-1111-111111111111',B='22222222-2222-2222-2222-222222222222';
const J=(b,s=200)=>new Response(JSON.stringify(b),{status:s});
function rig(over={}){
  let t=1e12,n=0; const db={},log=[]; const q={tokenDown:false,refreshDead:false,api:[],pricing:null,accounts:null,...over};
  const store={get:async u=>db[u]?{...db[u]}:null,put:async(u,f)=>{db[u]={...(db[u]||{}),...f};},del:async u=>{delete db[u];}};
  const fetch=async(url,o={})=>{
    url=String(url); const body=new URLSearchParams(o.body||''); log.push({url,body,raw:o.body,auth:(o.headers||{}).Authorization});
    if(url.includes('/submitCart')||url.includes('/cartDetails')){ if(q.cartErr) return J(q.cartErr.body,q.cartErr.s); if(q.api.length) return J({},q.api.shift()); return J(q.cart||{id:'cart-9',status:'Draft',paymentUrl:'https://uat.qxo.com/pay/cart-9',lineItems:[{productId:'859505',name:'Shingles',quantity:66,uom:'BDL'}]}); }
    if(url.endsWith('/token')){
      if(q.tokenDown) return J({error:'server_error'},503);
      if(body.get('grant_type')==='refresh_token'){ await new Promise(r=>setTimeout(r,15)); if(q.refreshDead||body.get('refresh_token')!=='R'+n) return J({error:'invalid_grant'},400); }
      n++; return J({access_token:'A'+n,refresh_token:'R'+n,expires_in:1800});
    }
    if(url.endsWith('/userinfo')) return J({commercetools_id:'prof-1'});
    if(url.includes('/accounts?')) return J({accounts:q.accounts||[{accountLegacyId:'280381',accountName:'Test Co',accountEnabled:true,isAccountClosed:false,accountViewPrices:true,branch:{branchName:'DENVER HUB BRANCH',branchNumber:'300',address:{state:'CO'}}}]});
    if(url.includes('/pricing?')){ if(q.api.length) return J({},q.api.shift()); return J(q.pricing||{success:true,result:{priceInfo:{'39596':{EA:199.21},'250315':{PC:0},'334229':{BAG:83.33}},unavailableSkuList:['334229','250315']},messages:null}); }
    return new Response('',{status:200});
  };
  const Q=createQxo({clientId:'cid',redirectUri:'https://srv/cb',env:'uat',secret:'s3cret',store,fetch,now:()=>t});
  const signIn=async u=>{ const url=new URL(Q.start(u)); const tk=await Q.callback({code:'c',state:url.searchParams.get('state')}); return Q.finish(u,tk); };
  return {Q,db,log,q,signIn,tick:ms=>{t+=ms;}};
}
(async()=>{
  console.log('\n=== sign-in ===');
  { const r=rig(), u=new URL(r.Q.start(A)), p=u.searchParams;
    check('goes to the QXO test realm with PKCE and offline_access', u.href.startsWith('https://identity-uat.qxo.digital/realms/becnus/')&&p.get('code_challenge_method')==='S256'&&p.get('scope')==='openid offline_access'&&p.get('redirect_uri')==='https://srv/cb', u.href);
    const tk=await r.Q.callback({code:'c',state:p.get('state')});
    const v=r.log[0].body.get('code_verifier');
    check('the verifier sent later matches the challenge sent first', crypto.createHash('sha256').update(v).digest('base64url')===p.get('code_challenge'), v);
    check('nothing is connected until the Even user confirms', !r.db[A], JSON.stringify(r.db));
    check('a different Even account cannot finish it', await code(r.Q.finish(B,tk))==='wrong_account'&&!r.db[A]&&!r.db[B], '');
    check('and the ticket is burned by the attempt', await code(r.Q.finish(A,tk))==='expired', '');
    check('a sign-in answer cannot be replayed', await code(r.Q.callback({code:'c',state:p.get('state')}))==='expired', '');
  }
  { const r=rig(), s=new URL(r.Q.start(A)).searchParams.get('state'); r.tick(11*60000); check('a sign-in left open 10+ minutes expires', await code(r.Q.callback({code:'c',state:s}))==='expired',''); }
  { const r=rig(), d=await r.signIn(A);
    check('one account is picked on its own', d.account_id==='280381'&&d.accounts[0].branch==='DENVER HUB BRANCH', JSON.stringify(d));
    check('tokens are encrypted at rest', !/A1|R1/.test(Buffer.from(r.db[A].tokens.split('.')[2],'base64url').toString('latin1')), r.db[A].tokens);
    check('status never carries a token', !/token|A1|R1/.test(JSON.stringify(await r.Q.status(A))), '');
    r.db[B]={...r.db[A]};
    check("another user's token row will not open", await code(r.Q.prices(B,[{item:'39596'}]))==='reconnect', '');
  }
  { const two=['111','222'].map(id=>({accountLegacyId:id,accountEnabled:true,isAccountClosed:false,branch:{}})); const r=rig({accounts:[...two,{accountLegacyId:'333',isAccountClosed:true}]}); const d=await r.signIn(A);
    check('two accounts: the contractor picks, closed ones are hidden', d.account_id===null&&d.accounts.length===2&&await code(r.Q.prices(A,[{item:'1'}]))==='pick_account', JSON.stringify(d));
    check("an account that isn't theirs is refused", await code(r.Q.pickAccount(A,'999'))==='bad_account', '');
    await r.Q.pickAccount(A,'222'); await r.Q.prices(A,[{item:'39596'}]); check('the picked account is the one priced', /accountId=222/.test(r.log.at(-1).url), r.log.at(-1).url);
  }
  console.log('\n=== prices ===');
  { const r=rig(); await r.signIn(A); const p=await r.Q.prices(A,[{item:'39596',uom:'ea'},{item:'250315'},{item:'334229'},{item:'bad item!'}]);
    check('the whole list goes in one request', r.log.filter(x=>x.url.includes('/pricing')).length===1&&decodeURIComponent(r.log.at(-1).url).includes('skuIds=39596:EA,250315,334229'), r.log.at(-1).url);
    check('a price of 0 is no price, never free', !p['250315']&&p['39596'].EA.price===199.21, JSON.stringify(p));
    check('out of stock is marked, price kept', p['334229'].BAG.inStock===false&&p['39596'].EA.inStock===true, JSON.stringify(p));
    const kept=dropPrices({items:[{itemNumber:'1',unitPrice:9.5,currentSKU:{listPrice:3,uom:'EA'}}]});
    check('the item check saves items without their prices', JSON.stringify(kept)==='{"items":[{"itemNumber":"1","currentSKU":{"uom":"EA"}}]}', JSON.stringify(kept));
    check('no price is saved anywhere', !/199|83\.33/.test(JSON.stringify(r.db)), '');
  }
  { const r=rig({pricing:{success:false,result:null,messages:[{code:4002}]}}); await r.signIn(A); check('nothing priced comes back empty, not an error', JSON.stringify(await r.Q.prices(A,[{item:'1'}]))==='{}', ''); }
  { const r=rig(); await r.signIn(A); r.q.api=[429]; const n=r.log.length; check('429 backs off: no instant retry', await code(r.Q.prices(A,[{item:'1'}]))==='slow_down'&&r.log.length===n+1, ''); }
  check('empty result is safe', JSON.stringify(cleanPrices(null))==='{}', '');
  console.log('\n=== staying signed in ===');
  { const r=rig(); await r.signIn(A); r.tick(29.5*60000);
    await Promise.all([1,2,3].map(()=>r.Q.prices(A,[{item:'39596'}])));
    check('three calls at once refresh only once', r.log.filter(x=>x.body.get('grant_type')==='refresh_token').length===1, '');
    r.tick(29.5*60000); check('the newest refresh token is the one used next', await code(r.Q.prices(A,[{item:'39596'}]))==='ok', '');
  }
  { const r=rig(); await r.signIn(A); r.q.api=[401]; check('a 401 refreshes and retries once', await code(r.Q.prices(A,[{item:'39596'}]))==='ok', ''); r.q.api=[401,401]; check('twice is an error, not a loop', await code(r.Q.prices(A,[{item:'39596'}]))==='qxo_unavailable', ''); }
  { const r=rig(); await r.signIn(A); r.tick(40*60000); r.q.tokenDown=true; check('QXO being down does not disconnect anyone', await code(r.Q.prices(A,[{item:'1'}]))==='qxo_unavailable'&&!!r.db[A], '');
    r.q.tokenDown=false; r.q.refreshDead=true; check('a sign-in QXO ended asks to reconnect', await code(r.Q.prices(A,[{item:'1'}]))==='reconnect'&&!r.db[A], ''); }
  { const r=rig(); await r.signIn(A); await r.Q.disconnect(A); check('disconnect deletes ours and revokes at QXO', !r.db[A]&&/\/revoke$/.test(r.log.at(-1).url), ''); }
  check('off without a client id', createQxo({redirectUri:'x',secret:'s'}).on===false, '');
  console.log('\n=== matching our lines ===');
  { const {matchLines,ruleFor}=require('../lib/qxo-map'); const P={859505:{BDL:{price:40,inStock:true}},586865:{RL:{price:91.44,inStock:true}},557536:{PC:{price:8,inStock:false}},859677:{BDL:{price:60,inStock:true}}}; let calls=0;
    const m=async(d,q,u)=>(await matchLines([{description:d,qty:q,unit:u}],async()=>{calls++;return P;}))[0];
    let r=await m('Architectural shingles',22,'per square'); check('22 squares of shingles = 66 bundles', r.item==='859505'&&r.qty===66&&r.total===2640, JSON.stringify(r));
    r=await m('Architectural shingles',66,'bundle (33.33 sf, 3 bundles/square)'); check('bundles stay bundles', r.qty===66, JSON.stringify(r));
    r=await m('Roof underlayment',3,'per roll'); check('roll size unknown: unit price, no made-up total', r.price===91.44&&r.total===undefined, JSON.stringify(r));
    r=await m('Drip edge, color, 10 ft',20,'each'); check('10 ft drip edge converts, out of stock shown', r.qty===20&&r.total===160&&r.inStock===false, JSON.stringify(r));
    r=await m('Ridge cap shingles',6,'per bundle'); check('ridge cap is not priced as field shingles', r.item==='859677', JSON.stringify(r));
    check('a brand with no match is not swapped for another', ruleFor('Self-adhered underlayment, IKO GoldShield (peel and stick)')===null&&ruleFor('GAF Timberline architectural shingles').items.every(i=>i.brand==='gaf'), '');
    check('wrong kinds stay out', ['3/4" CDX plywood','Fire treated plywood','#15 felt underlayment','Ceramic tile adhesive','3-tab shingles','PVC pipe 3 in','Tile floor'].every(d=>ruleFor(d)===null), '');
    check('sq ft is never read as squares', (await m('Architectural shingles',2200,'sq ft')).total===undefined, '');
    check('our own peel and stick lines find their exact product', ruleFor('Self-adhered underlayment, Polyglass IRXE (peel and stick)').items[0].item==='351259'&&ruleFor('Self-adhered underlayment, APOC SB1 (peel and stick)').items.every(i=>i.item==='537266'), '');
    { const both=async()=>({859505:{BDL:{price:40,inStock:true}},756597:{BDL:{price:44,inStock:true}}}); const x=(await matchLines([{description:'Architectural shingles',qty:1,unit:'square'}],both))[0]; check('the South Florida item wins over the other-region one, approval noted', x.item==='756597'&&x.md===true&&x.total===132, JSON.stringify(x)); }
    { const x=(await matchLines([{description:'Ridge cap shingles',qty:60,unit:'lf'}],async()=>({652341:{BDL:{price:50,inStock:true}}})))[0]; check('ridge cap by the foot uses that bundle\'s own length', x.qty===3&&x.total===150, JSON.stringify(x)); }
    check('every item number is unique and well formed', (()=>{const src=fs.readFileSync(path.join(__dirname,'..','lib','qxo-map.js'),'utf8'); const n=[...src.matchAll(/I\('(\w+)', '(\w+)'/g)].map(m=>m[1]); return n.length>35&&new Set(n).size===n.length&&n.every(x=>/^\d{4,6}$/.test(x));})(), '');
    calls=0; await matchLines([{description:'Architectural shingles',qty:1,unit:'square'},{description:'Roof underlayment',qty:1,unit:'roll'}],async()=>{calls++;return P;}); check('whole list is one price request', calls===1, calls);
    check('no price on the account = nothing shown', (await matchLines([{description:'Ridge vent',qty:40,unit:'lf'}],async()=>({})))[0]===null, '');
  }
  console.log('\n=== cart ===');
  { const U='3f2c8a1e-7b4d-4c9a-9e1f-2a6b8c0d4e5f', it=[{item:'859505',uom:'BDL',qty:66}], sent=r=>JSON.parse(r.log.filter(x=>x.url.includes('/submitCart')).at(-1).raw), full=async p=>{try{return await p;}catch(e){return e;}};
    let r=rig(); await r.signIn(A); let c=await r.Q.createCart(A,{uuid:U,items:it,name:'Smith roof',ship:{method:'P'}}), b=sent(r);
    check('pickup cart: account, branch, items, and no apiSiteId anywhere', b.accountId==='280381'&&b.shipping.shippingMethod==='P'&&b.shipping.shippingBranch==='300'&&b.lineItems[0].itemNumber==='859505'&&b.lineItems[0].quantity===66&&!/apiSiteId/i.test(JSON.stringify(b)), JSON.stringify(b));
    check('comes back to Even with the cart id, order name is unique to this cart', b.paymentFinishedRedirectUrl==='https://even-os.com/?qxo=cart&c={{ cartId }}'&&b.orderName==='Smith roof 3f2c8a1e'&&b.UUID===U, JSON.stringify(b));
    check('hands back the pay page exactly, nothing to double-check', c.paymentUrl==='https://uat.qxo.com/pay/cart-9'&&c.check.length===0, JSON.stringify(c));
    c=await r.Q.createCart(A,{uuid:U,items:it,ship:{method:'D',address:'123 Main St',city:'Davie',state:'fl',zip:'33314'}}); b=sent(r);
    check('delivery uses D and the job address, no branch', b.shipping.shippingMethod==='D'&&b.shipping.address.state==='FL'&&!b.shipping.shippingBranch, JSON.stringify(b.shipping));
    r.q.cart={id:'cart-9',status:'Draft',paymentUrl:'https://uat.qxo.com/p',lineItems:[{productId:'C-859505',name:'Shingles',quantity:66,uom:'SQ'}]};
    c=await r.Q.createCart(A,{uuid:U,items:it,ship:{method:'P'}}); check('we counted bundles, QXO has squares: say so before he pays', c.check[0]&&c.check[0].why==='unit'&&c.check[0].uom==='SQ'&&c.check[0].want==='BDL', JSON.stringify(c.check));
    r.q.cart={id:'x',status:'Draft',paymentUrl:'https://qxo.com.evil.io/p',lineItems:[]}; check("a pay page that isn't QXO's is refused", (await full(r.Q.createCart(A,{uuid:U,items:it,ship:{method:'P'}}))).code==='qxo_unavailable', '');
    r.q.cart=null; r.q.cartErr={s:400,body:{success:false,messages:[{code:1007,value:'jobNumber is invalid.'}],traceId:'tr-1'}}; let e=await full(r.Q.createCart(A,{uuid:U,items:it,ship:{method:'P'}})); check('a refusal keeps the reason, trace ID and time for QXO', e.code==='cart_rejected'&&e.detail==='jobNumber is invalid.'&&e.trace==='tr-1'&&/^\d{4}-/.test(e.at), JSON.stringify(e));
    r.q.cartErr={s:403,body:{}}; check('ordering not turned on for the account', (await full(r.Q.createCart(A,{uuid:U,items:it,ship:{method:'P'}}))).code==='cart_off', '');
    r.q.cartErr=null; r.q.api=[401]; const n=r.log.length; check('expired sign-in renews once and reuses the same cart ID', (await full(r.Q.createCart(A,{uuid:U,items:it,ship:{method:'P'}}))).id==='cart-9'&&r.log.slice(n).filter(x=>x.url.includes('/submitCart')).every(x=>JSON.parse(x.raw).UUID===U), '');
    r.db[A].accounts.forEach(a=>delete a.branchNo); await r.Q.createCart(A,{uuid:U,items:it,ship:{method:'P'}}); check('connected before branch numbers were kept: looked up again', sent(r).shipping.shippingBranch==='300'&&r.db[A].accounts[0].branchNo==='300', JSON.stringify(r.db[A].accounts));
    r.q.cart={id:'cart-9',status:'Approved',orderNumber:'ORD7',paymentUrl:null,lineItems:[]}; c=await r.Q.cart(A,'cart-9','280381'); check('after paying, QXO is asked for the real status', c.status==='Approved'&&c.orderNumber==='ORD7'&&!/apiSiteId/i.test(r.log.at(-1).url)&&/cartId=cart-9/.test(r.log.at(-1).url), JSON.stringify(c));
    const no=(x)=>{try{cleanCart({uuid:U,items:it,ship:{method:'P'},...x});return 'ok';}catch(e){return e.detail;}};
    check('bad carts never leave: half bundles, empty, no ZIP, bad ID', no({items:[{item:'1',qty:2.5}]})==='qty'&&no({items:[{item:'1',qty:0}]})==='empty'&&no({ship:{method:'D',address:'1 A St',city:'Davie',state:'FL'}})==='address'&&no({uuid:'x'})==='uuid'&&no({items:[{item:'1',qty:-1}]})==='qty', '');
    check('the same item on two lines is added up', cleanCart({uuid:U,items:[{item:'1',qty:3},{item:'1',qty:4}],ship:{}}).lineItems[0].quantity===7, '');
    check('no price is kept with the cart', !/"(price|unitPrice|total|lineItems|lines)"/i.test(JSON.stringify(r.db)), JSON.stringify(r.db)); }
  console.log('\n=== wiring ===');
  const srv=fs.readFileSync(path.join(__dirname,'..','server.js'),'utf8'),html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  check('internal accounts only until QXO approves us', /u\.is_internal === true/.test(srv)&&(srv.match(/api\/suppliers\/qxo[^\n]*qxoRoute/g)||[]).length===10, (srv.match(/api\/suppliers\/qxo[^\n]*qxoRoute/g)||[]).length);
  check('the app finishes a sign-in on return, card hidden by default', /qxoReturn\(\);/.test(html)&&/id="qxo-card" hidden/.test(html), '');
  check('QXO prices never go in the list that gets sent', !/qxo/i.test(html.slice(html.indexOf('function buildMaterialList('),html.indexOf('function openMaterialList('))), '');
  { const cut=(a,b)=>html.slice(html.indexOf(a),html.indexOf(b,html.indexOf(a)));
    const lu=new Function('unitLabel',cut('function listUnit(','function buildMaterialList(')+';return listUnit;')((u,l)=>l==='es'?({roll:'rollo',bundle:'paquete',box:'caja'}[u]||u):u);
    check('the sent list reads the way a counter talks', [lu('per roll',3,'en'),lu('bundle (33.33 sf, 3 bundles/square)',66,'en'),lu('per box',2,'en'),lu('per bundle',1,'en'),lu('ea',4,'en'),lu('per roll',3,'es'),lu('per 10 ft stud',5,'en')].join()==='rolls,bundles,boxes,bundle,ea,rollos,per 10 ft stud', [lu('per roll',3,'en'),lu('bundle (33.33 sf)',66,'en'),lu('per roll',3,'es')].join());
    const im=new Function('catRoot',cut('const MATLIST_SERVICE_CATS=','window._myShops=')+';return isMaterialLine;')(c=>String(c||'').split(' - ')[0]);
    check('dumpsters and site costs stay off the supply house list', !im({qty:1,unit:'week (7-day)',category:'Equipment Rental',priced:'catalog'})&&!im({qty:1,unit:'haul',category:'General Conditions - Dumpster',priced:'catalog'})&&im({qty:3,unit:'per roll',category:'Roofing',priced:'catalog'}), ''); }
  // Whole rolls and bundles on the list (founder's 12/22 run showed 2.2 rolls). QXO refuses fractions too.
  const wq=new Function(html.slice(html.indexOf('const WHOLE_UNITS='),html.indexOf('function buildMaterialList('))+';return wholeQty;')();
  check('counted items round up, measured ones keep their decimals', wq(2.2,'per roll')===3&&wq(2.2,'coil')===3&&wq(4.4,'coil, 100 ft')===5&&wq(1.2,'spool')===2&&wq(5.5,'bundle (33.33 sf)')===6&&wq(66,'ea')===66&&wq(3.0000000001,'ea')===3&&wq(2.5,'cu yd')===2.5&&wq(120.4,'lf')===120.4&&wq(1.5,'gal')===1.5&&wq(2.5,'each/ft')===2.5, [wq(2.2,'per roll'),wq(5.5,'bundle (33.33 sf)'),wq(2.5,'cu yd'),wq(2.5,'each/ft')].join());
  // 2027-01-01: the first real order stopped here. Saving the branch number tried to make a new row without tokens.
  { const sv=require('fs').readFileSync(require('path').join(__dirname,'..','server.js'),'utf8');
    const src=sv.slice(sv.indexOf('const qxoStore = {'),sv.indexOf('const QXO = require')), calls=[];
    const st=new Function('sbRest',src+';return qxoStore;')(async(m,p,b)=>{calls.push(m);return {ok:m!=='POST'||!!b.tokens};});
    await st.put('u',{accounts:[{id:'1',branchNo:'555'}]}); await st.put('u',{tokens:'t',accounts:[]}); await st.put('u',{tokens:'t'});
    check('saving the branch updates the row; only a new sign-in makes one',calls.join()==='PATCH,POST,PATCH',calls.join()); }
  { const r=await require('../lib/qxo-map').matchLines([{description:'19/32 inch CDX plywood sheets for full re-deck',qty:66,unit:'ea'}],async()=>({10940:{PC:{price:38.4,inStock:true}}}));
    check('a plywood sheet is one piece',r[0].qty===66,JSON.stringify(r)); }
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
