// Navegador com captura: abre uma janela do Chrome (ou Edge/Chromium) instalado na máquina e acompanha as requisições
// dela pelo Chrome DevTools Protocol, como a aba Network do F12. A conexão é um pipe (--remote-debugging-pipe): sem porta
// aberta e sem dependências. A janela usa um perfil próprio, separado do navegador da pessoa.
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';

const MAX_ENTRIES=3000,MAX_BODY=1024*1024,MAX_POST=256*1024;
const BODY_TYPES=new Set(['Document','XHR','Fetch','EventSource','Other']); // os outros tipos (imagem, script, css...) ficam sem corpo
const TEXTUAL=/json|text|xml|javascript|html|x-www-form-urlencoded|graphql/i;

/** caminho do navegador: CONTEXT_MAPS_BROWSER, ou o Chrome/Edge/Chromium instalado no lugar de costume */
export function findBrowser(env=process.env,platform=process.platform,exists=existsSync){
 if(env.CONTEXT_MAPS_BROWSER)return exists(env.CONTEXT_MAPS_BROWSER)?env.CONTEXT_MAPS_BROWSER:null;
 const list=[];
 if(platform==='win32'){
  for(const base of [env.PROGRAMFILES,env['PROGRAMFILES(X86)'],env.LOCALAPPDATA].filter(Boolean))
   list.push(path.join(base,'Google','Chrome','Application','chrome.exe'));
  for(const base of [env['PROGRAMFILES(X86)'],env.PROGRAMFILES].filter(Boolean))
   list.push(path.join(base,'Microsoft','Edge','Application','msedge.exe'));
 }else if(platform==='darwin'){
  list.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Chromium.app/Contents/MacOS/Chromium','/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
 }else{
  for(const dir of String(env.PATH||'').split(':').filter(Boolean))
   for(const name of ['google-chrome','google-chrome-stable','chromium','chromium-browser','microsoft-edge'])list.push(path.posix.join(dir,name));
 }
 return list.find(p=>exists(p))||null;
}

const fromExtensionInitiator=init=>{
 if(!init)return false;
 if(/^chrome-extension:/i.test(init.url||''))return true;
 for(let st=init.stack;st;st=st.parent)for(const f of st.callFrames||[])if(/^chrome-extension:/i.test(f.url||''))return true;
 return false;
};
const lowerHeaders=obj=>Object.entries(obj||{}).map(([k,v])=>[k,String(v)]);
const mergeHeaders=(base,extra)=>{ // os cabeçalhos "extra" (cookies incluídos) completam os que o Chrome mostra primeiro
 const out=new Map(base.map(([k,v])=>[k.toLowerCase(),[k,v]]));
 for(const [k,v] of lowerHeaders(extra))out.set(k.toLowerCase(),[k,v]);
 return [...out.values()];
};

export function createCapture({profileDir=process.env.CONTEXT_MAPS_BROWSER_PROFILE||path.join(tmpdir(),'context-maps-browser'),launch=spawn}={}){
 let child=null,write=null,cmdSeq=0,seq=0,rev=0,status={running:false,url:'',browser:null,error:null,startedAt:null};
 const pending=new Map(),entries=[],byKey=new Map(),byId=new Map(),pages=new Map(); // sessão → URL das páginas (abas) da janela
 const bump=()=>{rev++;};
 function send(method,params={},sessionId){
  if(!write)return Promise.reject(new Error('navegador fechado'));
  const id=++cmdSeq;
  return new Promise((resolve,reject)=>{
   pending.set(id,{resolve,reject});
   write.write(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})})+'\0');
  });
 }
 const sendQuiet=(...a)=>send(...a).catch(()=>null);
 function add(entry){
  entry.id=++seq;entries.push(entry);byId.set(entry.id,entry);
  if(entries.length>MAX_ENTRIES){const old=entries.shift();byId.delete(old.id);}
  bump();return entry;
 }
 const keyOf=(sessionId,requestId)=>`${sessionId}|${requestId}`;
 async function onAttached({sessionId,targetInfo}){
  const fromExtension=/^(chrome-extension|devtools):/i.test(targetInfo.url||'');
  if(fromExtension||!['page','iframe','worker','service_worker','shared_worker'].includes(targetInfo.type)){ // páginas de extensões (antivírus etc.) e internas ficam de fora
   await sendQuiet('Runtime.runIfWaitingForDebugger',{},sessionId);return;}
  if(targetInfo.type==='page')pages.set(sessionId,targetInfo.url||'');
  await sendQuiet('Network.enable',{maxPostDataSize:MAX_POST},sessionId);
  await sendQuiet('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:true,flatten:true},sessionId); // iframes e workers da página
  await sendQuiet('Runtime.runIfWaitingForDebugger',{},sessionId);
 }
 function finishRedirect(entry,redirectResponse,next){
  entry.status=redirectResponse.status;entry.statusText=redirectResponse.statusText||'';
  entry.resHeaders=mergeHeaders(entry.resHeaders||[],redirectResponse.headers);entry.mime=redirectResponse.mimeType||entry.mime;
  entry.redirectedTo=next;entry.done=true;entry.ms=entry.ms??null;bump();
 }
 async function onEvent(method,params,sessionId){
  if(method==='Target.attachedToTarget')return onAttached(params);
  if(method==='Target.detachedFromTarget'){pages.delete(params.sessionId);return;}
  if(!method.startsWith('Network.'))return;
  const key=keyOf(sessionId,params.requestId);
  if(method==='Network.requestWillBeSent'){
   const {request,type,wallTime,redirectResponse,timestamp}=params,prev=byKey.get(key);
   if(!/^https?:/i.test(request.url))return; // páginas internas do navegador (chrome://, data:, blob:) ficam de fora
   if(fromExtensionInitiator(params.initiator))return; // requisições disparadas por extensões (ex.: antivírus que injeta scripts na página)
   if(prev&&redirectResponse)finishRedirect(prev,redirectResponse,request.url);
   const entry=add({type:type||'Other',method:request.method,url:request.url,reqHeaders:lowerHeaders(request.headers),reqBody:request.postData??null,
    hasPostData:!!request.hasPostData,status:null,statusText:'',mime:'',resHeaders:[],resBody:null,resEncoded:false,
    at:Math.round((wallTime||Date.now()/1000)*1000),t0:timestamp,ms:null,done:false,failed:null,redirectedFrom:prev&&redirectResponse?prev.id:null});
   byKey.set(key,entry);
   if(entry.hasPostData&&entry.reqBody==null){const r=await sendQuiet('Network.getRequestPostData',{requestId:params.requestId},sessionId);if(r?.postData!=null){entry.reqBody=r.postData.slice(0,MAX_POST);bump();}}
   return;
  }
  const entry=byKey.get(key);if(!entry)return;
  if(method==='Network.requestWillBeSentExtraInfo'){entry.reqHeaders=mergeHeaders(entry.reqHeaders,params.headers);bump();return;}
  if(method==='Network.responseReceivedExtraInfo'){entry.resHeaders=mergeHeaders(entry.resHeaders,params.headers);if(entry.status==null&&params.statusCode)entry.status=params.statusCode;bump();return;}
  if(method==='Network.responseReceived'){
   const r=params.response;entry.status=r.status;entry.statusText=r.statusText||'';entry.mime=r.mimeType||'';entry.resHeaders=mergeHeaders(lowerHeaders(r.headers),Object.fromEntries(entry.resHeaders));
   if(params.type)entry.type=params.type;bump();return;
  }
  if(method==='Network.loadingFinished'){
   entry.done=true;entry.ms=entry.t0!=null?Math.round((params.timestamp-entry.t0)*1000):null;bump();
   if(BODY_TYPES.has(entry.type)&&(TEXTUAL.test(entry.mime)||entry.type!=='Document')&&(params.encodedDataLength??0)<=MAX_BODY*4){
    const b=await sendQuiet('Network.getResponseBody',{requestId:params.requestId},sessionId);
    if(b){
     if(b.base64Encoded){const buf=Buffer.from(b.body,'base64');if(TEXTUAL.test(entry.mime)){entry.resBody=buf.toString('utf8').slice(0,MAX_BODY);}else{entry.resBody=buf.length<=MAX_BODY?b.body:null;entry.resEncoded=entry.resBody!=null;}}
     else entry.resBody=String(b.body).slice(0,MAX_BODY);
     entry.resTruncated=String(b.body).length>MAX_BODY;bump();
    }
   }
   return;
  }
  if(method==='Network.loadingFailed'){entry.done=true;entry.failed=params.canceled?'canceled':params.errorText||'failed';entry.ms=entry.t0!=null?Math.round((params.timestamp-entry.t0)*1000):null;bump();}
 }
 function attachPipe(readStream){
  let buf='';
  readStream.setEncoding('utf8');
  readStream.on('data',chunk=>{
   buf+=chunk;let i;
   while((i=buf.indexOf('\0'))>=0){
    const raw=buf.slice(0,i);buf=buf.slice(i+1);
    let msg;try{msg=JSON.parse(raw);}catch{continue;}
    if(msg.id&&pending.has(msg.id)){const p=pending.get(msg.id);pending.delete(msg.id);msg.error?p.reject(new Error(msg.error.message)):p.resolve(msg.result);}
    else if(msg.method)onEvent(msg.method,msg.params||{},msg.sessionId).catch(()=>{});
   }
  });
 }
 function closed(error){
  child=null;write=null;pages.clear();
  for(const p of pending.values())p.reject(new Error('navegador fechado'));pending.clear();
  status={...status,running:false,error:error||null};bump();
 }
 async function navigate(url){
  const all=[...pages],sessionId=(all.find(([,u])=>u==='about:blank')||all[0])?.[0]; // a janela abre em about:blank
  if(!sessionId)return false;
  await send('Page.navigate',{url},sessionId);status.url=url;bump();return true;
 }
 /** abre a janela (ou leva a janela aberta para a URL); window = {width, height, left, top} */
 async function start({url,window:w={},clear=true}={}){
  const target=String(url||'').trim();
  if(!/^https?:\/\//i.test(target))throw Object.assign(new Error('Informe uma URL http(s)'),{status:400});
  if(clear)clearEntries();
  if(child&&write){await navigate(target);await sendQuiet('Browser.getVersion');return info();}
  const exe=findBrowser();
  if(!exe)throw Object.assign(new Error('Chrome não encontrado; instale o Chrome ou informe o caminho em CONTEXT_MAPS_BROWSER'),{status:501});
  await mkdir(profileDir,{recursive:true});
  const size=[Math.round(w.width||480),Math.round(w.height||820)],pos=[Math.round(w.left??40),Math.round(w.top??60)];
  const args=['--remote-debugging-pipe',`--user-data-dir=${profileDir}`,'--no-first-run','--no-default-browser-check','--disable-extensions','--disable-features=Translate',
   `--window-size=${size.join(',')}`,`--window-position=${pos.join(',')}`,'--app=about:blank',...String(process.env.CONTEXT_MAPS_BROWSER_ARGS||'').split(/\s+/).filter(Boolean)]; // CONTEXT_MAPS_BROWSER_ARGS: opções extras (ex.: --headless=new nos testes)
  const proc=launch(exe,args,{stdio:['ignore','ignore','ignore','pipe','pipe'],windowsHide:false});
  child=proc;write=proc.stdio[3];attachPipe(proc.stdio[4]);
  proc.on('exit',()=>{if(child===proc)closed(null);});
  proc.on('error',e=>{if(child===proc)closed(e.message);});
  write.on('error',()=>{});
  status={running:true,url:target,browser:path.basename(exe),error:null,startedAt:Date.now()};bump();
  try{
   await send('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:true,flatten:true});
   for(let i=0;i<50&&!pages.size;i++)await new Promise(r=>setTimeout(r,100)); // a página about:blank se conecta
   if(!await navigate(target))throw new Error('página do navegador indisponível');
  }catch(e){stop();throw Object.assign(new Error(`Não foi possível controlar o navegador: ${e.message}`),{status:500});}
  return info();
 }
 function stop(){
  const proc=child;
  if(proc){sendQuiet('Browser.close');setTimeout(()=>{try{proc.kill();}catch{}},1500);}
  closed(null);return info();
 }
 function clearEntries(){entries.length=0;byKey.clear();byId.clear();bump();}
 const summary=e=>({id:e.id,type:e.type,method:e.method,url:e.url,status:e.status,statusText:e.statusText,mime:e.mime,at:e.at,ms:e.ms,done:e.done,failed:e.failed,redirectedFrom:e.redirectedFrom,redirectedTo:e.redirectedTo||null,hasBody:e.reqBody!=null});
 function info(){return {...status,rev,count:entries.length,last:seq};}
 /** a lista inteira; com since = a revisão que o painel já tem, nada mudou → só o estado */
 function list(since=-1){return Number(since)===rev?{...info(),unchanged:true}:{...info(),entries:entries.map(summary)};}
 function detail(id){const e=byId.get(Number(id));return e?{...summary(e),reqHeaders:e.reqHeaders,reqBody:e.reqBody,resHeaders:e.resHeaders,resBody:e.resBody,resEncoded:e.resEncoded,resTruncated:!!e.resTruncated}:null;}
 return {start,stop,clear:clearEntries,info,list,detail,_event:onEvent,_attached:onAttached};
}
