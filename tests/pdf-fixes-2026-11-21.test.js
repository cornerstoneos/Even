// PDF fixes from the first real job (L399 Makinton plumbing, ES, 2026-11-17).
const fs=require('fs'),path=require('path');
let pass=0,fail=0;
const check=(n,c,d)=>{c?(pass++,console.log(`  PASS  ${n}`)):(fail++,console.log(`  FAIL  ${n}\n         ${d}`))};
const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
const fnSrc=n=>{const s=html.indexOf(`function ${n}(`);return html.slice(s,html.indexOf('\n}',s)+2);};
const proposalJobLine=new Function(fnSrc('proposalJobLine')+';return proposalJobLine;')();
console.log('\n=== job line on the proposal ===');
check('city not repeated when the label already names it', proposalJobLine({jobAddress:'Fort Lauderdale, FL',project:'1316 NE 14th Ave, Fort Lauderdale'})==='1316 NE 14th Ave, Fort Lauderdale');
check('city kept when the label is just a name', proposalJobLine({jobAddress:'Aventura, FL',project:'Smith Kitchen'})==='Aventura, FL  ·  Smith Kitchen');
check('no label: the city alone', proposalJobLine({jobAddress:'Aventura, FL',project:''})==='Aventura, FL');
check('each paragraph is measured in the font and width it prints in', /font\(size,o\.bold,o\.c\); lines=doc\.splitTextToSize\(String\(t\),width\(\)-\(o\.in\|\|0\)\)/.test(html));
check('landscape, and the pages after the first use the full width', /new jsPDF\(\{unit:'pt',format:'letter',orientation:'landscape'\}\)/.test(html)&&/doc\.getNumberOfPages\(\)===1\?CX-34:W-M/.test(html));
console.log('\n=== Spanish cost sheet header ===');
check('"UNIDAD" and the unit-cost header no longer overlap (short label)', /\['DESCRIPCIÓN','CANT\.','UNIDAD','C\. UNIT\.','TOTAL',''\]/.test(html));
console.log('\n=== every script on the page parses ===');
{ const vm=require('vm'), bad=[]; for(const m of html.matchAll(/<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/g)){ if(/type="(?!text\/javascript)/.test(m[1])) continue; try{ new vm.Script(m[2]); }catch(e){ bad.push(e.message); } }
  check('index.html has no script errors', bad.length===0, bad.join()); }
console.log('\n=== iPad PDF and the back button (2027-01-01) ===');
{ const tab=n=>new Function('navigator',fnSrc('opensPdfInTab').split('\n')[0]+';return opensPdfInTab();')(n), mac='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15';
  check('an iPad opens the PDF in its own tab, a real Mac downloads it', tab({userAgent:mac,maxTouchPoints:5})&&!tab({userAgent:mac,maxTouchPoints:0})&&tab({userAgent:'iPhone',maxTouchPoints:5}), '');
  const tags=html.match(/<(input|textarea)\b[^>]*>/g)||[], open=tags.filter(x=>/id="(biz|sbiz|prop)-|class="q-other"/.test(x)&&!/type="(file|checkbox|radio|hidden|range|color)"/.test(x)&&!/autocomplete="off"/.test(x));
  check("the browser can't put an answer back in a business or client box", open.length===0, open.join('\n')); }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail?1:0);
