// Fluxo no navegador: o card abre uma janela do Chrome controlada pelo servidor (aqui sem janela, --headless=new) e o
// painel lateral mostra as requisições dela. O login federado simulado (tests/fixtures/fake-idp.mjs, com ?auto=1) passa
// sozinho pelas telas: authn, redirecionamento com o code, troca por tokens, userinfo e a API do app.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {launch} from './launch.mjs';
import {createFakeIdp} from './fixtures/fake-idp.mjs';
const here=path.dirname(fileURLToPath(import.meta.url)),root=path.resolve(here,'..');
const work=await mkdtemp(path.join(tmpdir(),'cm-bf-'));
const port=4209,base=`http://127.0.0.1:${port}`,idpPort=4312,idp=`http://127.0.0.1:${idpPort}`;
const fakeIdp=createFakeIdp();await new Promise(r=>fakeIdp.listen(idpPort,'127.0.0.1',r));
const args=['--headless=new',...(process.platform==='linux'?['--no-sandbox']:[])].join(' ');
const server=spawn(process.execPath,['server.mjs'],{cwd:root,env:{...process.env,PORT:String(port),PRESENTATIONS_DIR:path.join(work,'presentations'),CONTEXT_MAPS_CONFIG:path.join(work,'config.json'),
 CONTEXT_MAPS_BROWSER_ARGS:args,CONTEXT_MAPS_BROWSER_PROFILE:path.join(work,'browser-profile'),...(process.env.BROWSER_EXECUTABLE?{CONTEXT_MAPS_BROWSER:process.env.BROWSER_EXECUTABLE}:{})},stdio:['ignore','pipe','inherit']});
await new Promise((ok,fail)=>{server.stdout.once('data',ok);server.once('exit',c=>fail(new Error(`server exit ${c}`)));});
const H={'x-context-maps':'1','content-type':'application/json'};
const call=async(method,route,body)=>{const r=await fetch(`${base}/api${route}`,{method,headers:H,body:body===undefined?undefined:JSON.stringify(body)});assert.ok(r.ok,`${method} ${route} -> ${r.status}`);return r.json();};
const browser=await launch();
try{
 // BF-01: a captura exige o cabeçalho do app (os dados do login passam por ela) e só aceita http(s)
 assert.equal((await fetch(`${base}/api/capture`)).status,403);
 assert.equal((await call('GET','/capture')).running,false);
 assert.equal((await fetch(`${base}/api/capture/start`,{method:'POST',headers:H,body:JSON.stringify({url:'file:///etc/passwd'})})).status,400);

 const made=await call('POST','/presentations',{title:'Login'});
 await call('PUT',`/presentations/${made.id}`,{title:'Login',roots:[{id:'r',title:'Login federado',children:[{id:'c1',title:'Fluxo ao vivo',children:[]}]}]});
 const ctx=await browser.newContext({locale:'en-US',viewport:{width:1500,height:900},extraHTTPHeaders:{'x-context-maps':'1'}});
 const page=await ctx.newPage();page.setDefaultTimeout(process.env.CI?30000:15000);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(`${base}/?p=${made.id}`);await page.locator('.node').first().waitFor();await page.locator('#expand').click();
 await page.locator('#edit-switch').click();await page.locator('#fit').click();
 const card=async()=>JSON.parse(await readFile(path.join(work,'presentations',`${made.id}.json`),'utf8')).roots[0].children[0];

 // BF-02: "Browser" no menu do card pede título e URL; o card ganha a miniatura e o painel abre
 await page.locator('[data-id="c1"]').hover();await page.locator('[data-id="c1"] .edit-fab').click();
 await page.locator('#radial-menu [aria-label^="Add a browser flow"]').click();
 const dlg=page.locator('.bf-modal');await dlg.waitFor();
 await dlg.getByLabel('Title').fill('Login com o Okta');
 await dlg.getByLabel('Start URL').fill('ftp://nope');await dlg.getByRole('button',{name:'Add to card'}).click();
 await dlg.locator('.oa-status',{hasText:'http(s)'}).waitFor(); // endereço inválido: a janela continua aberta
 await dlg.getByLabel('Start URL').fill(`${idp}/?auto=1`);await dlg.getByRole('button',{name:'Add to card'}).click();
 const panel=page.locator('.bf-viewer');await panel.waitFor();
 assert.equal(await panel.locator('.oa-head strong').textContent(),'Login com o Okta');
 let stored;for(let i=0;i<40;i++){stored=(await card()).images?.[0];if(stored?.src)break;await new Promise(r=>setTimeout(r,100));}
 assert.equal(stored.kind,'browser');assert.equal(stored.url,`${idp}/?auto=1`);assert.deepEqual(stored.watch,[]);
 assert.match(await readFile(path.join(work,stored.src),'utf8'),/Login com o Okta/);
 assert.match(await panel.locator('.bf-status').textContent(),/Browser closed/);
 assert.match(await panel.locator('.bf-pinned').textContent(),/No highlighted requests/);

 // BF-03: um destaque criado à mão, com asserções, antes de abrir o navegador
 await panel.getByRole('button',{name:'+ Highlight'}).click();
 const editor=panel.locator('.bf-rule-edit');
 await editor.getByLabel('Method').selectOption('POST');await editor.getByLabel('URL (a piece, or with *)').fill('/oauth2/*/v1/token');
 await editor.getByLabel('Name').fill('Troca do code por tokens');
 await editor.getByLabel(/^Asserts/).fill('res.status: eq 200\nres.body.token_type: eq Bearer\nres.body.access_token: isString\nres.status: eq 201');
 await editor.getByRole('button',{name:'Save'}).click();
 await panel.locator('.bf-pin',{hasText:'Troca do code por tokens'}).locator('.bf-wait').waitFor();

 // BF-04: abrir o navegador; o login simulado passa sozinho e as requisições aparecem ao vivo, com o destaque casado
 await panel.getByRole('button',{name:'▶ Open browser'}).click();
 await panel.locator('.bf-status',{hasText:/Browser open/}).waitFor();
 const pin=panel.locator('.bf-pin',{hasText:'Troca do code por tokens'});
 await pin.locator('.bf-code',{hasText:'200'}).waitFor();
 await pin.locator('.bf-asserts-pill',{hasText:'✗ 1/4'}).waitFor(); // 3 passam, a de propósito errada (201) falha
 await panel.locator('.bf-req',{hasText:'/api/me'}).waitFor();
 const paths=await panel.locator('.bf-req .bf-path').evaluateAll(els=>els.map(e=>e.firstChild.textContent));
 for(const want of ['/login','/api/v1/authn','/oauth2/default/v1/token','/oauth2/default/v1/userinfo','/api/me'])assert.ok(paths.includes(want),`${want} in ${paths}`);
 assert.ok(paths.some(p=>p.startsWith('/callback?')),'callback'); // a query (com o code) fica escondida na lista
 assert.equal(await panel.locator('.bf-req.is-pinned').count(),1);

 // BF-05: 📌 numa requisição cria um destaque (método + caminho) e ele já aparece casado
 const userinfo=panel.locator('.bf-req',{hasText:'/v1/userinfo'});await userinfo.hover();
 await userinfo.getByRole('button',{name:'Highlight this request'}).click();
 await panel.locator('.bf-pin',{hasText:'GET /v1/userinfo'}).locator('.bf-code',{hasText:'200'}).waitFor();
 let saved;for(let i=0;i<40;i++){saved=(await card()).images[0].watch;if(saved.length===2)break;await new Promise(r=>setTimeout(r,100));}
 assert.deepEqual(saved.map(r=>[r.name,r.method,r.match]),[['Troca do code por tokens','POST','/oauth2/*/v1/token'],['GET /v1/userinfo','GET','/oauth2/default/v1/userinfo']]);

 // BF-06: detalhe da requisição destacada: asserções, resposta e requisição com segredos mascarados; 👁 mostra
 await pin.locator('.bf-pin-main').click();
 const detail=panel.locator('.bf-detail');await detail.locator('.bf-tabs').waitFor();
 assert.equal(await detail.locator('.bf-tabs [aria-selected=true]').textContent(),'Asserts 3/4');
 assert.deepEqual(await detail.locator('.bf-assert-list li').evaluateAll(l=>l.map(x=>x.className)),['is-ok','is-ok','is-ok','is-bad']);
 await detail.getByRole('tab',{name:'Response'}).click();
 const resText=await detail.locator('.bf-detail-body').textContent();
 assert.match(resText,/"token_type": ?"Bearer"/);assert.match(resText,/"access_token": ?"eyJhbG…••••••"/);assert.doesNotMatch(resText,/eyJhbGciOiJSUzI1NiIsImtpZCI6ImRlbW8ta2V5/);
 await detail.getByRole('tab',{name:'Request'}).click();
 const reqText=await detail.locator('.bf-detail-body').textContent();
 assert.match(reqText,/code=••••••/);assert.match(reqText,/code_verifier=••••••/);assert.match(reqText,/grant_type=authorization_code/);
 assert.match(reqText,/callback\?code=••••••&state=st-4821/); // o Referer também esconde o code
 await panel.getByRole('button',{name:'👁 Show secrets'}).click();
 assert.match(await detail.locator('.bf-detail-body').textContent(),/code=c0d3-/);
 await panel.getByRole('button',{name:'👁 Show secrets'}).click();
 await detail.getByRole('button',{name:'← Back'}).click();await panel.locator('.bf-list').waitFor();

 // BF-07: ocultar um endereço (ex.: telemetria) some com ele da lista e fica guardado no card
 const fav=panel.locator('.bf-req',{hasText:'/favicon.ico'}).first();await fav.hover();
 await fav.getByRole('button',{name:`Hide requests to 127.0.0.1:${idpPort}`}).click();
 await panel.locator('.bf-ignored',{hasText:/hidden/}).waitFor();
 const ofIdp=panel.locator('.bf-req',{hasText:`127.0.0.1:${idpPort}`});
 assert.equal(await ofIdp.count(),0);
 await panel.locator('.bf-ignored').click();assert.ok(await ofIdp.count()>5);
 const again=ofIdp.first();await again.hover();await again.getByRole('button',{name:'Show this address again'}).click();
 await panel.locator('.bf-ignored').waitFor({state:'hidden'});

 // BF-08: recomeçar limpa a lista e refaz o fluxo; fechar o painel fecha o navegador e atualiza a miniatura
 await panel.getByRole('button',{name:'↻ Start again'}).click();
 await pin.locator('.bf-code',{hasText:'200'}).waitFor();
 assert.equal(await panel.locator('.bf-req',{hasText:'/oauth2/default/v1/token'}).count(),1);
 const thumbBefore=(await card()).images[0].src;
 await panel.getByRole('button',{name:'Close the browser flow'}).click();await panel.waitFor({state:'detached'});
 for(let i=0;i<40&&(await call('GET','/capture')).running;i++)await new Promise(r=>setTimeout(r,100));
 assert.equal((await call('GET','/capture')).running,false);
 let thumbAfter;for(let i=0;i<40;i++){thumbAfter=(await card()).images[0].src;if(thumbAfter!==thumbBefore)break;await new Promise(r=>setTimeout(r,100));}
 assert.notEqual(thumbAfter,thumbBefore);assert.match(await readFile(path.join(work,thumbAfter),'utf8'),/Troca do code por tokens/);

 // BF-09: clicar na miniatura reabre o painel com os destaques guardados
 await page.locator('[data-id="c1"] .image-button.is-browser').click();await panel.waitFor();
 assert.deepEqual(await panel.locator('.bf-pin strong').allTextContents(),['Troca do code por tokens','GET /v1/userinfo']);
 await panel.getByRole('button',{name:'Close the browser flow'}).click();

 assert.deepEqual(errors,[]);
 console.log('PASS BF-01..09 browser flow on cards: Chrome window driven over DevTools, live requests, highlights with asserts, masked secrets');
}finally{try{await fetch(`${base}/api/capture/stop`,{method:'POST',headers:H});}catch{}await browser.close();server.kill();fakeIdp.close();await new Promise(r=>setTimeout(r,500));await rm(work,{recursive:true,force:true}).catch(()=>{});}
