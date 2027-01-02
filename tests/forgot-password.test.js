// Forgot password (founder 2027-01-01): a way back in for anyone with an email password.
const html=require('fs').readFileSync(require('path').join(__dirname,'..','index.html'),'utf8');let f=0;
const check=(n,c)=>{console.log(`  ${c?'PASS':'FAIL'}  ${n}`);if(!c)f++;};
check('link on the sign-in form, both languages',/id="auth-forgot"><a [^>]*data-es="¿Olvidaste tu contraseña\?">Forgot password\?/.test(html));
check('the email link comes back to this site',/resetPasswordForEmail\(email,\{redirectTo:window\.location\.origin\}\)/.test(html));
check('the link opens the new-password box',/ev==='PASSWORD_RECOVERY'\) setTimeout\(openNewPassword,0\)/.test(html)&&/auth\.updateUser\(\{password:inp\.value\}\)/.test(html));
check('it never says whether an account exists',/If there's an account with that email/.test(html));
check('an expired link says so',/otp_expired/.test(html)&&/That link expired/.test(html));
process.exit(f?1:0);
