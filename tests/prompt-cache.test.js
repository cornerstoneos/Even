// Verifies the prompt restructure: block order, breakpoint placement, and that no
// prompt content was lost in the split.
const fs=require('fs'),path=require('path');
const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
let pass=0,fail=0;
const check=(n,c,d)=>{c?(pass++,console.log(`  PASS  ${n}`)):(fail++,console.log(`  FAIL  ${n}\n         ${d}`))};

const api=new Function(html.slice(html.indexOf('function applyCacheBreakpoint'),html.indexOf('async function callClaude('))+
  '\n;return {applyCacheBreakpoint};')();
const {applyCacheBreakpoint}=api;

console.log('\n=== Cache breakpoint placement ===');
const blocks=[{type:'text',text:'RULES'},{type:'text',text:'MARKET',cache_control:{type:'ephemeral'}},{type:'text',text:'JOB'}];
let body={};
applyCacheBreakpoint(body,[{role:'user',content:blocks}],true);
check('caller-placed breakpoint is respected, not overwritten',body.messages===undefined,
  'helper rewrote a payload that already had a breakpoint');
check('breakpoint is on MARKET (block 1), not RULES',!!blocks[1].cache_control&&!blocks[0].cache_control);
check('the volatile JOB block is NOT cached',!blocks[2].cache_control);

body={};
applyCacheBreakpoint(body,[{role:'user',content:'plain string prompt'}],true);
check('a plain string prompt still gets wrapped and cached',
  body.messages[0].content[0].cache_control?.type==='ephemeral');

body={};
const unmarked=[{type:'text',text:'a'},{type:'text',text:'b'}];
applyCacheBreakpoint(body,[{role:'user',content:unmarked}],true);
check('unmarked blocks fall back to caching the first',
  body.messages[0].content[0].cache_control?.type==='ephemeral'&&!body.messages[0].content[1].cache_control);

body={};
applyCacheBreakpoint(body,[{role:'user',content:blocks}],false);
check('useCache=false writes nothing',body.messages===undefined);
body={};
applyCacheBreakpoint(body,[{role:'assistant',content:'x'}],true);
check('non-user first message is left alone',body.messages===undefined);
body={};
applyCacheBreakpoint(body,[],true);
check('empty messages is safe',body.messages===undefined);

console.log('\n=== Prompt content survived the split ===');
const src=html.slice(html.indexOf('  const RULES=`'),html.indexOf('// ══ END SHARED PIPELINE ══'));
for(const frag of [
  'YOUR JOB IS THE SCOPE, NOT THE PRICE',
  'Never write a price for a catalog item',
  'Material delivery is a real supplier delivery charge',
  'Debris removal scales to debris volume',
  'MARGIN PROTECTORS',
  '"projectName":"string"',
  'punch list and touch-up labor',
  'Count every hour once',
  'never on top',
  'gets no supervision, coordination or site-verification line',
  'Plumbing, person-hours',
]) check(`RULES still carries: "${frag.slice(0,44)}…"`, src.includes(frag));
check('RULES no longer hands the model business numbers (overhead/profit/cushion)', !/\$\{ctx\.(oh|profit|cushion)\}/.test(src));
for(const frag of ['SCOPE:${scope}','ANSWERS:${ansText}','EXTRACTED:','Trade:${ctx.trade}'])
  check(`JOB still carries: ${frag}`, src.includes(frag));
check('MARKET block is the pricing block', /const MARKET=`\$\{pricingBlock\}`/.test(src));

console.log('\n=== Order is stable → volatile ===');
const iR=src.indexOf('const RULES'), iM=src.indexOf('const MARKET'), iJ=src.indexOf('const JOB');
check(`RULES(${iR}) < MARKET(${iM}) < JOB(${iJ})`, iR<iM&&iM<iJ);
check('scope text is NOT inside the cached prefix',
  src.indexOf('SCOPE:${scope}')>src.indexOf('const JOB'));

console.log('\n=== Request config ===');
check("estimate runs at medium effort", /const ESTIMATE_EFFORT='medium'/.test(html));
check('streaming call passes effort + onThinking',
  /callClaudeStream\(\[\{role:'user',content:promptBlocks\}\],EST_TOKENS,onDelta,true,\{effort:ESTIMATE_EFFORT,onThinking,sameInSameOut:true,kind:'estimate'(,bgBuild)?\}\)/.test(html));
check('non-streaming fallback passes effort too',
  /callClaude\(\[\{role:'user',content:promptBlocks\}\],12000,true,ESTIMATE_EFFORT,true\)/.test(html));
check('scope extraction asks for the same-in-same-out cache', /callClaude\(\[\{role:'user',content:msgContent\}\],3000,false,'low',true,'scope'\)/.test(html));
check('server caches scope and estimate requests', /built\.kind === 'scope' \|\| built\.kind === 'estimate'\) \? scopeCacheKey/.test(fs.readFileSync(path.join(__dirname,'..','server.js'),'utf8')));
check('a stalled stream\'s fallback shares the cache key and waits for the in-flight call', /JSON\.stringify\(\{ model, messages, output_config \}\)/.test(fs.readFileSync(path.join(__dirname,'..','server.js'),'utf8'))&&/scopeInflight\.has\(cacheKey\)/.test(fs.readFileSync(path.join(__dirname,'..','server.js'),'utf8')));
check('thinking summary requested only when a consumer exists',
  /if\(opts\.onThinking\) body\.thinking=\{type:'adaptive',display:'summarized'\}/.test(html));
check('thinking_delta is consumed by the stream parser',
  /delta\?\.type==='thinking_delta'/.test(html));

console.log('\n=== Progress bar arithmetic ===');
check('scripted phases now end at 20%, not 56%', /let progShown=20/.test(html));
check('line items span 60→96%', /setProg\(60\+Math\.min\(rendered\/EXPECT,1\)\*36/.test(html));
check('thinking creep is time-based, capped below the line-item floor',
  /if\(thinkBuf\)\{ setProg\(Math\.min\(progShown\+1\.6,58\)\); return; \}/.test(html));
// Reasoning text is no longer shown at all (founder 2026-10-07): only fixed status lines.
check('thinking text is never shown, only status lines', /stepEl\.textContent=THINK_STEPS\[idx\]/.test(html)&&!/thinkEl\.textContent/.test(html));
check('scripted phase 1 ends at 10%, phase 2 at 20% — no rewind into phase 3',
  /phase1Lines\.length\*10/.test(html) && /10\+Math\.round\(\(i\+1\)\/phase2Lines\.length\*10\)/.test(html));
check('backstop creep capped below the thinking band', /Math\.min\(progShown\+0\.8,44\)/.test(html));
check('monotonic guard still present', /progShown=Math\.max\(progShown,v\)/.test(html));



console.log('\n=== Truncation guard (the "cutoff synthesis" failure) ===');
check('streaming path watches message_delta for stop_reason',
  /evt\.type==='message_delta'&&evt\.delta\?\.stop_reason/.test(html));
check('streaming refuses to return a truncated body',
  /if\(stopReason==='max_tokens'\) throw new Error\('truncated_output'\)/.test(html));
check('non-streaming path checks stop_reason too',
  /if\(d\.stop_reason==='max_tokens'\) throw new Error\('truncated_output'\)/.test(html));
check('truncation is not swallowed by the generic network retry',
  /if\(e\.message==='truncated_output'\|\|e\.noRetry\) throw e;/.test(html));
check('truncation retries the STREAM with a bigger ceiling, not the fallback',
  /res=truncated\s*\n?\s*\? await Promise\.race\(\[callClaudeStream\(\[\{role:'user',content:promptBlocks\}\],EST_TOKENS_RETRY/.test(html));
check('retry ceiling is larger than the first attempt',
  /const EST_TOKENS=24000, EST_TOKENS_RETRY=48000/.test(html));
check('the contractor is told what is happening, not shown a generic error',
  /Long scope — giving it more room…/.test(html));

console.log('\n=== The money math is deterministic — effort cannot move it ===');
for(const [what,re_] of [
  ['the model output goes through the pricing engine', /const data=priceScope\(scoped,catalog,/],
  ['subtotal is a sum of priced lines', /data\.subtotal=round2\(data\.lineItems\.reduce/],
  ['overhead computed in code', /data\.overhead=\{pct:\+s\.oh\|\|0,amount:Math\.round\(data\.subtotal\*/],
  ['profit stacked on base in code', /amount:Math\.round\(base\*\(\(\+s\.profit/],
  ['total is a sum, never the model’s number', /data\.totalBid=round2\(data\.subtotal\+data\.overhead\.amount/],
  ['ancillary clamp runs on every estimate', /clampAncillaryToJobSize\(data,s\.lang\)/],
]) check(what, re_.test(html));



console.log('\n=== Auth redirects point at the live site, not Supabase defaults ===');
check('Google sign-in sends redirectTo',
  /signInWithOAuth\(\{provider:'google',options:\{redirectTo:window\.location\.origin\}\}\)/.test(html));
check('signUp sends emailRedirectTo (confirmation email would use Site URL otherwise)',
  /signUp\(\{ email, password, options:\{ emailRedirectTo: window\.location\.origin \} \}\)/.test(html));
// Comments may mention it; a localhost URL in a string literal is the bug.
check('no localhost URL hardcoded in the app',
  !/['"`]https?:\/\/localhost/.test(html), (html.match(/.{30}\/\/localhost.{30}/)||[])[0]);



console.log('\n=== Pro is granted by the Stripe webhook, not by a URL parameter ===');
const up=html.slice(html.indexOf('async function checkUpgradeReturn'),html.indexOf('checkUpgradeReturn();'));
check('the client never writes is_pro', !/\.update\(\{is_pro/.test(up),
  'a client-side is_pro write is a free-Pro hole — ?upgraded=true is not proof of payment');
check('it reads is_pro back instead', /\.select\('is_pro'\)/.test(up));
check('it polls for the webhook rather than failing on the race', /attempt<5/.test(up));
check('signed-out payers are told what to do, not silently granted Pro',
  /Sign in with the email you paid with/.test(up) && !/isPro=true;\s*\n\s*updateUserBadge\(\);\s*\n\s*window\.history/.test(up));
check('the webhook still verifies the Stripe signature',
  /verifyStripeSignature\(req\.body\.toString\('utf8'\), sig, secret\)/.test(fs.readFileSync(path.join(__dirname,'..','server.js'),'utf8')));



console.log('\n=== Upload caps are enforced on intake, not just on send ===');
check('one shared constant for the cap', /const MAX_IMAGES=10, MAX_DOCS=3;/.test(html));
check('images are capped when they arrive', /const imgs=allImgs\.slice\(0,MAX_IMAGES\)/.test(html));
check('PDFs are capped when they arrive', /const docs=allDocs\.slice\(0,MAX_DOCS\)/.test(html));
check('the send path uses the same constant, not a second number',
  /uploadedImages\.slice\(0,MAX_IMAGES\)/.test(html) && !/uploadedImages\.slice\(0,10\)/.test(html));
check('dropped files are disclosed, not silently discarded', /not included\./.test(html));
check('the screen no longer promises 20 images', !/Up to 20 images/.test(html));
check('screen copy matches the real cap', /Up to 10 photos \+ 3 PDFs/.test(html));

console.log(`\n──────────────\n${pass} passed, ${fail} failed\n`);
process.exit(fail?1:0);
