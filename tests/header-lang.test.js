// Spanish link + header crowding (Nov 7 build A). The browser check is
// tests/acceptance/header-lang-2026-11-07.js; these guard the wiring.
const fs=require('fs'),path=require('path');
let pass=0,fail=0;
const check=(n,c,d)=>{c?(pass++,console.log(`  PASS  ${n}`)):(fail++,console.log(`  FAIL  ${n}\n         ${d||''}`))};
const s=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
const fn=name=>{const i=s.indexOf('function '+name+'(');return i<0?'':s.slice(i,s.indexOf('\n}',i)+2);};
// Load initialLang alone with a fake location/localStorage.
const pick=(search,saved,throws,phone='en-US')=>new Function('location','localStorage','navigator',fn('initialLang')+';return initialLang();')(
  {search},{getItem(){if(throws)throw new Error('blocked');return saved;}},{language:phone});
check('?lang=es opens Spanish', pick('?lang=es',null)==='es');
check('the link wins over the saved choice', pick('?lang=en','es')==='en'&&pick('?lang=es','en')==='es');
check('no link: the saved choice', pick('','es')==='es');
check('no link, nothing saved: English', pick('',null)==='en');
check('first visit on a Spanish phone opens Spanish (founder 12/27)', ['es','es-US','es-419','ES-mx'].every(l=>pick('',null,false,l)==='es')&&pick('',null,false,'en-US')==='en'&&pick('',null,false,'')==='en');
check('a Spanish phone never beats a saved choice or an English link', pick('','en',false,'es-US')==='en'&&pick('?lang=en',null,false,'es-US')==='en');
check('junk values are ignored', pick('?lang=fr','xx')==='en');
check('storage blocked: no crash, link still works', pick('?lang=es',null,true)==='es'&&pick('',null,true)==='en');
const sl=fn('setLang');
check('setLang remembers the choice inside try/catch', /try\{\s*localStorage\.setItem\('even_lang',lang\);\s*\}catch/.test(sl), sl.slice(0,200));
check('the start-up applies the language on DOMContentLoaded', /addEventListener\('DOMContentLoaded',\(\)=>\{\s*const l=initialLang\(\)/.test(s));
check('topbar grid gives the wordmark only the middle space', /grid-template-columns:auto minmax\(0,1fr\) auto/.test(s));
check('wordmark steps aside when it does not fit (fitTopbar after the badge updates)', /function fitTopbar\(\)/.test(s)&&/updateAuthPanel\(\);\s*fitTopbar\(\);/.test(s));
check('phones: theme and folder icons leave the header, theme is in the menu',
  /@media\(max-width:480px\)\{[\s\S]{0,300}\.topbar \.theme-btn,#dashboard-topbar-btn\{display:none!important\}/.test(s)&&/onclick="toggleTheme\(\)"><i data-lucide="moon"[^>]*><\/i><span data-es="Modo claro \/ oscuro">Light \/ dark mode/.test(s));
{ // Spanish slips caught while recording the Spanish guide (12/27)
  const re=new RegExp(s.match(/const hasDemo=items\.some\(i=>\/(.+?)\/i\.test/)[1],'i');
  check('Spanish demolition lines count as demolition (no false warning)', ['Quitar las tejas existentes','Arrancar piso viejo','Desmontar gabinetes','Retirar escombros','Tear off shingles'].every(x=>re.test(x))&&!re.test('Instalar tejas'));
  check('job cards show the trade and date in the app language', /tradeLabel\(est\.trade\),date/.test(s)&&/est\.created_at\)\.toLocaleDateString\(appLang==='es'/.test(s));
}
{ // even-os.com/guide (founder approved 12/27)
  const g=fs.readFileSync(path.join(__dirname,'..','guide','index.html'),'utf8'), files=[...new Set([...g.matchAll(/\/guide\/([\w.-]+\.(?:mp4|jpg|png))/g)].map(m=>m[1]))];
  check('guide page: every clip and picture it names is there', files.length>=18&&files.every(f=>fs.existsSync(path.join(__dirname,'..','guide',f))), files.length+'');
  check('guide is in the app menu', /id="menu-guide" onclick="location\.href='\/guide'"/.test(s));
}
check('no made-up results on any page (founder rule: no guess as fact)', !/\d+% (faster|m[aá]s r[aá]pido)|close bids \d|trusted by [\d,]+/i.test(s));
console.log(`\n──────────────\n${pass} passed, ${fail} failed\n`);
process.exit(fail?1:0);
