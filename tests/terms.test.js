// Terms and privacy, the box at sign-up, and the box before connecting a supplier (founder 2027-01-01).
const fs=require('fs'),path=require('path'),R=f=>fs.readFileSync(path.join(__dirname,'..',f),'utf8');let f=0;
const check=(n,c)=>{console.log(`  ${c?'PASS':'FAIL'}  ${n}`);if(!c)f++;};
const L=R('legal.html'),h=R('index.html'),t=R('netlify.toml'),s=R('server.js');
check('the page names the company and holds both parts',/Black Lab Holdings LLC/.test(L)&&/id="terms"/.test(L)&&/id="privacy"/.test(L)&&!/Draft,/.test(L));
check('no em dashes, English only until the Spanish is read by a native reader',!L.includes('—')&&!/Términos y privacidad/.test(L));
check('/terms and /privacy open it',/from = "\/terms"\n  to = "\/legal\.html"/.test(t)&&/from = "\/privacy"\n  to = "\/legal\.html"/.test(t));
check('the date on the page is the version people agree to',/TERMS_VERSION='2027-01-02'/.test(h)&&/Effective January 2, 2027/.test(L));
const fn=n=>{const i=h.search(new RegExp(`(async )?function ${n}\\(`));return h.slice(i,h.indexOf('\n}',i));};
check('email and Google sign-up both stop without the box',/if\(!agreedTerms\(\)\) return;/.test(fn('handleAuth'))&&/^async function signInWithGoogle\(\)\{\n  if\(!agreedTerms\(\)\) return;/.test(fn('signInWithGoogle')));
check('what they agreed to is kept with the account',/data:\{terms:TERMS_VERSION,terms_at:/.test(fn('handleAuth'))&&/saveTermsAgreed\(\)/.test(fn('loadUserData')));
check('a supplier cannot be connected without its own box',fn('connectQxo').indexOf("getElementById('qxo-agree').checked")<fn('connectQxo').indexOf("'/start'")&&/supplier_agreements/.test(s));
process.exit(f?1:0);
