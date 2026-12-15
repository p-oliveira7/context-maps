// Navegador com captura: regras puras (casar destaques, mascarar segredos, asserções) e o protocolo com o Chrome simulado.
import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {matchRule,ruleFromEntry,maskHeaders,maskBody,maskUrl,parseAssertLines,checkRule,shortUrl} from '../capture-core.js';
import {createCapture,findBrowser} from '../capture.mjs';

test('CAP-01: highlight rules match by method and URL piece, full-URL glob or path glob',()=>{
 const e={method:'POST',url:'https://dev-1.okta.com/oauth2/default/v1/token?x=1'};
 assert.equal(matchRule({method:'POST',match:'/v1/token'},e),true);
 assert.equal(matchRule({method:'GET',match:'/v1/token'},e),false);
 assert.equal(matchRule({method:'',match:'/V1/TOKEN'},e),true);
 assert.equal(matchRule({match:'https://*.okta.com/oauth2/*'},e),true);
 assert.equal(matchRule({match:'/oauth2/*/v1/token'},e),true); // caminho (sem host nem query)
 assert.equal(matchRule({match:'/oauth2/*/v1/keys'},e),false);
 assert.equal(matchRule({match:''},e),false);
 assert.deepEqual(ruleFromEntry(e),{name:'POST /v1/token',method:'POST',match:'/oauth2/default/v1/token',asserts:''});
 assert.deepEqual(shortUrl(e.url),{host:'dev-1.okta.com',path:'/oauth2/default/v1/token?…'});
});

test('CAP-02: secrets are masked in headers, JSON and form bodies and URLs; the rest stays',()=>{
 const h=maskHeaders([['Authorization','Bearer eyJhbGciOiJSUzI1NiJ9.payload.sig'],['Cookie','sid=abc; theme=dark'],['Accept','application/json'],['Set-Cookie','idx=xyz; Path=/; HttpOnly']]);
 assert.deepEqual(h,[['Authorization','Bearer eyJhbG…••••••'],['Cookie','sid=••••••; theme=••••••'],['Accept','application/json'],['Set-Cookie','idx=••••••; Path=/; HttpOnly']]);
 const json=JSON.parse(maskBody('{"access_token":"eyJraWQiOiJhYmMiLCJhbGciOiJSUzI1NiJ9","token_type":"Bearer","expires_in":3600,"user":{"name":"Ana","password":"x"}}','application/json'));
 assert.deepEqual(json,{access_token:'eyJraW…••••••',token_type:'Bearer',expires_in:3600,user:{name:'Ana',password:'••••••'}});
 assert.equal(maskBody('grant_type=authorization_code&code=abc123&code_verifier=zzz&redirect_uri=http%3A%2F%2Flocalhost','application/x-www-form-urlencoded'),'grant_type=authorization_code&code=••••••&code_verifier=••••••&redirect_uri=http%3A%2F%2Flocalhost');
 assert.equal(maskUrl('http://localhost:3000/callback?code=abc&state=s1#id_token=eyJ'),'http://localhost:3000/callback?code=••••••&state=s1#id_token=••••••');
 assert.equal(maskBody('plain text','text/plain'),'plain text');
 assert.deepEqual(maskHeaders([['Referer','http://localhost:3000/callback?code=abc&state=s1'],['Location','/cb?code=x']]),[['Referer','http://localhost:3000/callback?code=••••••&state=s1'],['Location','/cb?code=••••••']]);
});

test('CAP-03: asserts use the API client syntax over the captured request and response',()=>{
 const detail={method:'POST',url:'https://x/token',status:200,mime:'application/json',resBody:'{"access_token":"a","token_type":"Bearer"}',
  resHeaders:[['Content-Type','application/json']],reqHeaders:[['Content-Type','application/x-www-form-urlencoded']],reqBody:'grant_type=authorization_code'};
 assert.deepEqual(parseAssertLines('res.status: eq 200\n# comentário\n\nres.body.access_token: isString'),[{name:'res.status',value:'eq 200',enabled:true},{name:'res.body.access_token',value:'isString',enabled:true}]);
 const out=checkRule({asserts:'res.status: eq 200\nres.body.token_type: eq Bearer\nres.headers.content-type: contains json\nres.status: eq 401'},detail);
 assert.deepEqual(out.map(r=>r.passed),[true,true,true,false]);
});

test('CAP-04: the browser is looked up where it is usually installed, or taken from CONTEXT_MAPS_BROWSER',()=>{
 const has=set=>p=>set.has(p);
 assert.equal(findBrowser({CONTEXT_MAPS_BROWSER:'/opt/c'},'linux',has(new Set(['/opt/c']))),'/opt/c');
 assert.equal(findBrowser({CONTEXT_MAPS_BROWSER:'/opt/c'},'linux',has(new Set())),null);
 assert.equal(findBrowser({PATH:'/usr/bin:/bin'},'linux',has(new Set(['/usr/bin/chromium']))),'/usr/bin/chromium');
 assert.match(findBrowser({LOCALAPPDATA:'C:\\U\\AppData\\Local'},'win32',p=>p.endsWith('chrome.exe')),/Google.Chrome.Application.chrome\.exe$/);
});

// Chrome simulado: responde aos comandos pelo pipe (mensagens JSON terminadas em \0) e manda os eventos de rede
function fakeChrome(){
 const toChrome=new PassThrough(),fromChrome=new PassThrough(),proc=new EventEmitter();
 proc.stdio=[null,null,null,toChrome,fromChrome];proc.kill=()=>proc.emit('exit',0);
 const out=msg=>fromChrome.write(JSON.stringify(msg)+'\0');
 const sent=[];let buf='';
 toChrome.setEncoding('utf8');
 toChrome.on('data',c=>{buf+=c;let i;while((i=buf.indexOf('\0'))>=0){const m=JSON.parse(buf.slice(0,i));buf=buf.slice(i+1);sent.push(m);
  if(m.method==='Target.setAutoAttach'&&!m.sessionId)setTimeout(()=>out({method:'Target.attachedToTarget',params:{sessionId:'S1',targetInfo:{type:'page',url:'about:blank'}}}),5);
  const result=m.method==='Network.getResponseBody'?{body:'{"access_token":"tok","token_type":"Bearer"}',base64Encoded:false}:{};
  out({id:m.id,result});}});
 return {proc,sent,out};
}
test('CAP-05: opening the window, following redirects and reading bodies over the DevTools pipe',async()=>{
 const fake=fakeChrome();
 const prev=process.env.CONTEXT_MAPS_BROWSER;process.env.CONTEXT_MAPS_BROWSER=process.execPath;
 try{
  const cap=createCapture({profileDir:path.join(tmpdir(),'cm-cap-test-profile'),launch:(exe,args)=>{assert.ok(args.includes('--remote-debugging-pipe'));assert.ok(args.some(a=>a.startsWith('--user-data-dir=')));return fake.proc;}});
  const info=await cap.start({url:'https://app.test/login'});
  assert.equal(info.running,true);
  assert.ok(fake.sent.some(m=>m.method==='Network.enable'&&m.sessionId==='S1'));
  assert.ok(fake.sent.some(m=>m.method==='Page.navigate'&&m.params.url==='https://app.test/login'));
  const ev=(method,params)=>fake.out({method,params,sessionId:'S1'});
  ev('Network.requestWillBeSent',{requestId:'1',type:'Document',timestamp:1,wallTime:1000,request:{url:'https://app.test/login',method:'GET',headers:{}}});
  ev('Network.requestWillBeSent',{requestId:'1',type:'Document',timestamp:1.1,wallTime:1000.1,request:{url:'https://idp.test/authorize',method:'GET',headers:{}},redirectResponse:{status:302,headers:{Location:'https://idp.test/authorize'}}});
  ev('Network.requestWillBeSent',{requestId:'2',type:'Fetch',timestamp:2,wallTime:1001,request:{url:'https://idp.test/oauth2/v1/token',method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},postData:'code=abc'}});
  ev('Network.requestWillBeSentExtraInfo',{requestId:'2',headers:{Cookie:'sid=1'}});
  ev('Network.responseReceived',{requestId:'2',type:'Fetch',response:{status:200,statusText:'OK',mimeType:'application/json',headers:{'Content-Type':'application/json'}}});
  ev('Network.loadingFinished',{requestId:'2',timestamp:2.25,encodedDataLength:40});
  ev('Network.requestWillBeSent',{requestId:'3',type:'Other',timestamp:3,request:{url:'chrome://new-tab-page/x.js',method:'GET',headers:{}}});
  await new Promise(r=>setTimeout(r,60));
  const list=cap.list();
  assert.deepEqual(list.entries.map(e=>[e.method,e.status,e.url]),[['GET',302,'https://app.test/login'],['GET',null,'https://idp.test/authorize'],['POST',200,'https://idp.test/oauth2/v1/token']]);
  assert.equal(list.entries[0].redirectedTo,'https://idp.test/authorize');assert.equal(list.entries[1].redirectedFrom,list.entries[0].id);
  const d=cap.detail(list.entries[2].id);
  assert.equal(d.reqBody,'code=abc');assert.equal(d.ms,250);assert.equal(d.resBody,'{"access_token":"tok","token_type":"Bearer"}');
  assert.deepEqual(d.reqHeaders,[['Content-Type','application/x-www-form-urlencoded'],['Cookie','sid=1']]);
  assert.equal(cap.list(list.rev).unchanged,true); // nada mudou desde a última leitura
  cap.clear();assert.equal(cap.list().entries.length,0);
  assert.equal(cap.stop().running,false);
  await assert.rejects(cap.start({url:'ftp://x'}),/http/);
 }finally{if(prev===undefined)delete process.env.CONTEXT_MAPS_BROWSER;else process.env.CONTEXT_MAPS_BROWSER=prev;}
});
