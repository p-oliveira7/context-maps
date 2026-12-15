// Login federado simulado (como o Okta): um app que manda para o provedor de identidade, o login por /api/v1/authn,
// o retorno com ?code= e a troca do código por tokens em /oauth2/v1/token, depois /userinfo e a API do próprio app.
// Serve ao teste do "fluxo no navegador" e para ensaiar a apresentação sem uma conta real.
// Com /?auto=1 as telas avançam sozinhas (para o teste automático, num navegador sem janela).
//   node tests/fixtures/fake-idp.mjs [porta]   (padrão 4310)
import {createServer} from 'node:http';
import {pathToFileURL} from 'node:url';

const b64=o=>Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt=payload=>`${b64({alg:'RS256',kid:'demo-key',typ:'JWT'})}.${b64(payload)}.${Buffer.from('assinatura-de-demonstracao').toString('base64url')}`;
const AUTO="const auto=document.cookie.includes('auto=1');const later=(fn,ms=700)=>auto&&setTimeout(fn,ms);";
const page=(title,body,script='')=>`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font-family:system-ui,sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;background:#f4f6fb;color:#1d2433}
.card{width:min(360px,90vw);padding:28px;border-radius:14px;background:#fff;box-shadow:0 8px 30px #1d243322}h1{font-size:20px;margin:0 0 6px}p{color:#5b6478;font-size:14px}
label{display:block;font-size:13px;margin:12px 0 4px;color:#3b4456}input{width:100%;box-sizing:border-box;padding:9px 10px;border:1px solid #c9d0dd;border-radius:8px;font:inherit}
button,a.btn{display:block;width:100%;margin-top:16px;padding:10px;border:0;border-radius:8px;background:#1662dd;color:#fff;font:600 15px system-ui;text-align:center;text-decoration:none;cursor:pointer}
.idp{border-top:4px solid #1662dd}.brand{font-weight:800;color:#1662dd;letter-spacing:.02em;margin-bottom:12px}pre{background:#f0f3f9;padding:10px;border-radius:8px;font-size:12px;overflow:auto}</style></head><body>${body}<script>${AUTO}${script}</script></body></html>`;

export function createFakeIdp(){
 const codes=new Map(),sessions=new Map();
 return createServer(async(req,res)=>{
  const url=new URL(req.url,`http://${req.headers.host}`),p=url.pathname;
  const send=(status,body,type='text/html; charset=utf-8',extra={})=>{res.writeHead(status,{'content-type':type,'cache-control':'no-store',...extra});res.end(body);};
  const json=(status,obj,extra)=>send(status,JSON.stringify(obj),'application/json',extra);
  const read=async()=>{let s='';for await(const c of req)s+=c;return s;};
  if(p==='/')return send(200,page('Portal Demo','<div class="card"><h1>Portal Demo</h1><p>Entre com a sua conta corporativa.</p><a class="btn" id="login" href="/login">Entrar com o Okta</a></div>','later(()=>document.getElementById(\'login\').click());'),'text/html; charset=utf-8',url.searchParams.get('auto')==='1'?{'set-cookie':'auto=1; Path=/'}:url.searchParams.get('auto')==='0'?{'set-cookie':'auto=; Path=/; Max-Age=0'}:{});
  if(p==='/login'){ // o app monta a URL de autorização (PKCE) e manda para o provedor
   const q=new URLSearchParams({client_id:'portal-demo',response_type:'code',scope:'openid profile email',redirect_uri:`http://${req.headers.host}/callback`,state:'st-4821',code_challenge:'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',code_challenge_method:'S256'});
   return send(302,'','text/plain',{location:`/oauth2/default/v1/authorize?${q}`});
  }
  if(p==='/oauth2/default/v1/authorize'){
   const back=url.searchParams.get('redirect_uri'),state=url.searchParams.get('state');
   return send(200,page('Okta (simulado)',`<div class="card idp"><div class="brand">okta · simulado</div><h1>Entrar</h1><form id="f"><label for="u">Usuário</label><input id="u" name="username" value="ana@empresa.com"><label for="pw">Senha</label><input id="pw" name="password" type="password" value="senha-de-demo"><button id="go">Entrar</button></form></div>`,
    `later(()=>document.getElementById('go').click());document.getElementById('f').onsubmit=async e=>{e.preventDefault();const r=await fetch('/api/v1/authn',{method:'POST',headers:{'content-type':'application/json',accept:'application/json'},body:JSON.stringify({username:u.value,password:pw.value,options:{warnBeforePasswordExpired:true}})});const d=await r.json();if(d.status==='SUCCESS')location.href='/oauth2/default/v1/authorize/finish?'+new URLSearchParams({sessionToken:d.sessionToken,redirect_uri:${JSON.stringify(back)},state:${JSON.stringify(state)}});};`));
  }
  if(p==='/api/v1/authn'&&req.method==='POST'){
   const body=JSON.parse(await read()||'{}');
   if(!body.username||!body.password)return json(401,{errorCode:'E0000004',errorSummary:'Authentication failed'});
   const token=`20111${Math.random().toString(36).slice(2,14)}`;sessions.set(token,body.username);
   return json(200,{status:'SUCCESS',expiresAt:new Date(Date.now()+300000).toISOString(),sessionToken:token,_embedded:{user:{id:'00u1demo',profile:{login:body.username,firstName:'Ana',lastName:'Souza',locale:'pt_BR'}}}},{'set-cookie':'DT=demo-device-token; Path=/; HttpOnly'});
  }
  if(p==='/oauth2/default/v1/authorize/finish'){
   const user=sessions.get(url.searchParams.get('sessionToken'));if(!user)return send(400,'sessão inválida','text/plain');
   const code=`c0d3-${Math.random().toString(36).slice(2,10)}`;codes.set(code,user);
   return send(302,'','text/plain',{location:`${url.searchParams.get('redirect_uri')}?code=${code}&state=${url.searchParams.get('state')}`,'set-cookie':'sid=idp-session-cookie-123; Path=/; HttpOnly'});
  }
  if(p==='/callback')return send(200,page('Portal Demo','<div class="card"><h1 id="hello">Entrando…</h1><p id="who"></p><pre id="out"></pre></div>',
   `(async()=>{const q=new URLSearchParams(location.search);const form=new URLSearchParams({grant_type:'authorization_code',code:q.get('code'),redirect_uri:location.origin+'/callback',client_id:'portal-demo',code_verifier:'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'});
   const t=await (await fetch('/oauth2/default/v1/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded',accept:'application/json'},body:form})).json();
   const info=await (await fetch('/oauth2/default/v1/userinfo',{headers:{authorization:'Bearer '+t.access_token}})).json();
   const me=await (await fetch('/api/me',{headers:{authorization:'Bearer '+t.access_token}})).json();
   document.getElementById('hello').textContent='Olá, '+info.given_name+'!';document.getElementById('who').textContent=info.email+' · perfil '+me.role;document.getElementById('out').textContent=JSON.stringify(me,null,2);})();`));
  if(p==='/oauth2/default/v1/token'&&req.method==='POST'){
   const form=new URLSearchParams(await read()),user=codes.get(form.get('code'));
   if(form.get('grant_type')!=='authorization_code'||!user)return json(400,{error:'invalid_grant',error_description:'The authorization code is invalid or has expired.'});
   codes.delete(form.get('code'));
   const now=Math.floor(Date.now()/1000),iss=`http://${req.headers.host}/oauth2/default`;
   return json(200,{token_type:'Bearer',expires_in:3600,scope:'openid profile email',
    access_token:jwt({ver:1,iss,aud:'api://default',iat:now,exp:now+3600,cid:'portal-demo',uid:'00u1demo',scp:['openid','profile','email'],sub:user}),
    id_token:jwt({sub:'00u1demo',name:'Ana Souza',email:user,ver:1,iss,aud:'portal-demo',iat:now,exp:now+3600,amr:['pwd'],idp:'00o1okta'})});
  }
  const bearer=String(req.headers.authorization||'').replace(/^Bearer\s+/i,'');
  if(p==='/oauth2/default/v1/userinfo'){
   if(!bearer)return json(401,{error:'invalid_token'},{'www-authenticate':'Bearer error="invalid_token"'});
   return json(200,{sub:'00u1demo',name:'Ana Souza',given_name:'Ana',family_name:'Souza',email:'ana@empresa.com',email_verified:true,locale:'pt-BR'});
  }
  if(p==='/api/me'){
   if(!bearer)return json(401,{error:'unauthorized'});
   return json(200,{id:'00u1demo',name:'Ana Souza',role:'admin',features:{newCheckout:true,betaReports:false},lastLogin:new Date().toISOString()});
  }
  if(p==='/favicon.ico')return send(204,'','text/plain');
  send(404,'not found','text/plain');
 });
}
if(import.meta.url===pathToFileURL(process.argv[1]||'').href){
 const port=Number(process.argv[2]||4310);
 createFakeIdp().listen(port,'127.0.0.1',()=>console.log(`Login federado simulado em http://127.0.0.1:${port}`));
}
