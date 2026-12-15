// Fluxo no navegador: o card abre uma janela do Chrome (controlada pelo servidor) e este painel lateral mostra as
// requisições dela, como a aba Network do F12. As "destacadas" (regras guardadas no card) ficam fixas em cima,
// com as asserções; segredos (tokens, cookies, senhas) aparecem mascarados até a pessoa pedir para mostrar.
import {sidePanel} from './openapi.js?v=9';
import {createBodyView} from './response-view.js?v=6';
import {matchRule,ruleFromEntry,maskHeaders,maskBody,maskUrl,checkRule,shortUrl} from './capture-core.js?v=1';

function h(tag,props={},...children){
 const e=document.createElement(tag);
 for(const [k,v] of Object.entries(props||{})){
  if(v===undefined||v===null||v===false)continue;
  if(k==='class')e.className=v;else if(k==='dataset')Object.assign(e.dataset,v);
  else if(k.startsWith('on'))e.addEventListener(k.slice(2).toLowerCase(),v);
  else e.setAttribute(k,v===true?'':v);
 }
 for(const c of children.flat())if(c!==null&&c!==undefined&&c!==false)e.append(c instanceof Node?c:String(c));
 return e;
}
const fmtSize=n=>n<1024?`${n} B`:n<1048576?`${(n/1024).toFixed(1)} KB`:`${(n/1048576).toFixed(1)} MB`;
const api=async(method,route,body)=>{
 const res=await fetch(`api/capture${route}`,{method,headers:{'x-context-maps':'1',...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
 const data=await res.json().catch(()=>({}));
 if(!res.ok)throw new Error(data.error||String(res.status));
 return data;
};
const statusClass=e=>e.failed?'is-bad':e.status==null?'is-wait':e.status>=400?'is-bad':e.status>=300?'is-redirect':'is-ok';
const statusText=(e,t)=>e.failed?t('bfFailed'):e.status==null?'…':String(e.status);
const newId=()=>Math.random().toString(36).slice(2,9);
const METHODS=['','GET','POST','PUT','PATCH','DELETE','OPTIONS'];

/** miniatura do card: janela de navegador com a URL e as requisições destacadas */
export function browserCardSvg(flow,title){
 const esc=s=>String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
 const cut=(s,n)=>{s=String(s??'');return s.length>n?s.slice(0,n-1)+'…':s;};
 let host='';try{host=new URL(flow.url).host;}catch{host=flow.url||'';}
 const rules=(flow.watch||[]).slice(0,5);
 const color=m=>({GET:'#4fb286',POST:'#e0a03a',PUT:'#5a8fd8',PATCH:'#b07cd8',DELETE:'#d86a5a'}[m]||'#8b95a5');
 const rows=rules.map((r,i)=>{const y=150+i*44;return `<rect x="36" y="${y}" width="568" height="34" rx="8" fill="#1d2330" stroke="#2f3a4c"/><rect x="48" y="${y+8}" width="62" height="18" rx="4" fill="${color(r.method)}" opacity=".9"/><text x="79" y="${y+21}" font-size="11" font-weight="700" text-anchor="middle" fill="#10141b">${esc(r.method||'ANY')}</text><text x="124" y="${y+22}" font-size="14" fill="#dbe3ee">${esc(cut(r.name||r.match,52))}</text>`;}).join('');
 const more=(flow.watch||[]).length>5?`<text x="36" y="${150+5*44+16}" font-size="12" fill="#8b95a5">+ ${(flow.watch||[]).length-5}</text>`:'';
 const empty=rules.length?'':`<text x="320" y="230" font-size="15" text-anchor="middle" fill="#8b95a5">F12 · Network</text>`;
 return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400" width="640" height="400" font-family="Segoe UI, system-ui, sans-serif"><rect width="640" height="400" rx="16" fill="#141922"/><rect width="640" height="48" rx="16" fill="#202836"/><rect y="32" width="640" height="16" fill="#202836"/><circle cx="26" cy="24" r="6" fill="#d86a5a"/><circle cx="46" cy="24" r="6" fill="#e0a03a"/><circle cx="66" cy="24" r="6" fill="#4fb286"/><rect x="90" y="12" width="520" height="24" rx="12" fill="#141922"/><text x="106" y="29" font-size="13" fill="#9fb0c6">🔒 ${esc(cut(host,60))}</text><text x="36" y="96" font-size="22" font-weight="700" fill="#eef3fa">${esc(cut(title,40))}</text><text x="36" y="124" font-size="13" fill="#8b95a5">${esc(cut(flow.url,80))}</text>${rows}${more}${empty}</svg>`;
}

/** janela de criar/editar o fluxo: título e URL inicial. onPick({title,url}) */
export function openBrowserDialog({t,current=null,onPick}){
 const title=h('input',{type:'text',class:'bf-input','aria-label':t('bfTitle'),placeholder:t('bfTitle'),value:current?.title||''});
 const url=h('input',{type:'url',class:'bf-input','aria-label':t('bfStartUrl'),placeholder:'https://app.example.com/login',value:current?.url||''});
 const status=h('p',{class:'oa-status',role:'status','aria-live':'polite'});
 const close=()=>{document.removeEventListener('keydown',onKey,true);modal.remove();};
 const onKey=e=>{if(e.key==='Escape'){e.stopPropagation();close();}};
 const ok=h('button',{type:'button',class:'primary',onClick:()=>{
  const u=url.value.trim();if(!/^https?:\/\//i.test(u)){status.textContent=t('bfUrlInvalid');status.classList.add('is-error');url.focus();return;}
  close();onPick({title:title.value.trim()||(()=>{try{return new URL(u).host;}catch{return u;}})(),url:u});
 }},t(current?'bfSave':'bfAdd'));
 const modal=h('div',{class:'oa-modal bf-modal',role:'dialog','aria-modal':'true','aria-labelledby':'bf-dlg-title'},
  h('div',{class:'oa-box bf-box'},
   h('h2',{id:'bf-dlg-title'},t(current?'bfEditTitle':'bfNewTitle')),
   h('p',{class:'dw-hint'},t('bfNewIntro')),
   h('label',{class:'bf-field'},h('span',{},t('bfTitle')),title),
   h('label',{class:'bf-field'},h('span',{},t('bfStartUrl')),url),status,
   h('div',{class:'oa-actions'},h('button',{type:'button',onClick:close},t('bfCancel')),ok)));
 for(const inp of [title,url])inp.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();ok.click();}});
 document.addEventListener('keydown',onKey,true);document.body.append(modal);(current?url:title).focus();
}

/**
 * Painel lateral do fluxo. flow = {url, watch:[{id,name,method,match,asserts}]}; onChange(flow) grava no card.
 */
export function openBrowserFlow({flow:initial,title,t,onChange,onClose}){
 const flow={url:initial?.url||'',watch:(initial?.watch||[]).map(r=>({id:r.id||newId(),...r})),ignore:[...(initial?.ignore||[])]};
 let entries=[],rev=-1,running=false,info={},timer=0,closed=false,reveal=false,showAll=false,showIgnored=false,filter='',selected=null,editing=null,stickBottom=true;
 const details=new Map(),checks=new Map(); // id da requisição → detalhe completo; → resultado das asserções por regra
 const bodyUi=createBodyView({h,t,fmtSize});
 const panel=sidePanel({title,t,className:'bf-viewer',labels:{close:t('bfClose'),resize:t('bfResize'),resizeHint:t('openApiResizeHint')},onClose:()=>{closed=true;clearTimeout(timer);if(running)api('POST','/stop').catch(()=>{});onClose?.();}});
 const save=()=>onChange?.({url:flow.url,watch:flow.watch.map(({id,name,method,match,asserts})=>({id,name,method,match,asserts})),ignore:[...flow.ignore]});

 // cabeçalho: abrir/recomeçar, fechar o navegador, mostrar segredos
 const openBtn=h('button',{type:'button',class:'dw-toggle bf-open',onClick:()=>start()},t('bfOpen'));
 const stopBtn=h('button',{type:'button',class:'dw-gear',hidden:true,onClick:()=>stop()},t('bfStop'));
 const revealBtn=h('button',{type:'button',class:'dw-gear','aria-pressed':'false',title:t('bfRevealHint'),onClick:()=>{reveal=!reveal;revealBtn.setAttribute('aria-pressed',String(reveal));render();}},t('bfReveal'));
 const closeBtn=panel.head.querySelector('.oa-close');for(const b of [openBtn,stopBtn,revealBtn])panel.head.insertBefore(b,closeBtn);

 const status=h('p',{class:'bf-status',role:'status','aria-live':'polite'});
 const urlInput=h('input',{type:'url',class:'bf-input bf-url','aria-label':t('bfStartUrl'),value:flow.url,placeholder:'https://…'});
 urlInput.addEventListener('change',()=>{flow.url=urlInput.value.trim();save();});
 urlInput.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();flow.url=urlInput.value.trim();save();start();}});
 const pinnedList=h('div',{class:'bf-pinned',role:'list','aria-label':t('bfPinned')});
 const addRuleBtn=h('button',{type:'button',class:'bf-mini',onClick:()=>{editing={id:newId(),name:'',method:'',match:'',asserts:'',isNew:true};render();}},t('bfAddRule'));
 const filterInput=h('input',{type:'search',class:'bf-input bf-filter',placeholder:t('bfFilter'),'aria-label':t('bfFilter')});
 filterInput.addEventListener('input',()=>{filter=filterInput.value.trim().toLowerCase();renderList();});
 const allBox=h('input',{type:'checkbox'});allBox.addEventListener('change',()=>{showAll=allBox.checked;renderList();});
 const ignoredBtn=h('button',{type:'button',class:'bf-mini bf-ignored','aria-pressed':'false',hidden:true,onClick:()=>{showIgnored=!showIgnored;ignoredBtn.setAttribute('aria-pressed',String(showIgnored));renderList();}});
 const clearBtn=h('button',{type:'button',class:'bf-mini',onClick:async()=>{try{await api('POST','/clear');}catch{}entries=[];details.clear();checks.clear();selected=null;rev=-1;render();}},t('bfClear'));
 const list=h('div',{class:'bf-list',role:'list','aria-label':t('bfRequests'),tabindex:'0'});
 list.addEventListener('scroll',()=>{stickBottom=list.scrollTop+list.clientHeight>=list.scrollHeight-24;});
 const detailBox=h('div',{class:'bf-detail',hidden:true});
 const main=h('div',{class:'bf-main'},
  h('div',{class:'bf-urlrow'},urlInput),status,
  h('section',{class:'bf-section'},h('div',{class:'bf-section-head'},h('h3',{},t('bfPinned')),addRuleBtn),pinnedList),
  h('section',{class:'bf-section bf-grow'},h('div',{class:'bf-section-head'},h('h3',{},t('bfRequests')),filterInput,h('label',{class:'bf-check'},allBox,h('span',{},t('bfAll'))),ignoredBtn,clearBtn),list));
 panel.el.append(main,detailBox);

 const mU=url=>reveal?url:maskUrl(url);
 const hostOf=url=>{try{return new URL(url).host;}catch{return '';}};
 const ignored=e=>flow.ignore.includes(hostOf(e.url));
 const visible=e=>(showIgnored||!ignored(e))&&(showAll||['Document','XHR','Fetch','EventSource','Other','WebSocket'].includes(e.type))&&(!filter||e.url.toLowerCase().includes(filter)||e.method.toLowerCase()===filter);
 const rulesOf=e=>flow.watch.filter(r=>matchRule(r,e));
 const matchesOf=r=>entries.filter(e=>matchRule(r,e));
 async function ensureDetail(id){
  if(details.has(id))return details.get(id);
  try{const d=await api('GET',`/entries/${id}`);if(d.done)details.set(id,d);return d;}catch{return null;}
 }
 async function evaluate(){ // asserções das destacadas: a última requisição concluída de cada regra
  let changed=false;
  for(const r of flow.watch){
   const last=matchesOf(r).filter(e=>e.done).at(-1);if(!last||!String(r.asserts||'').trim())continue;
   const key=`${r.id}|${last.id}|${r.asserts}`;if(checks.has(key))continue;
   const d=await ensureDetail(last.id);if(!d?.done)continue;
   checks.set(key,checkRule(r,d));changed=true;
  }
  if(changed)renderPinned();
 }
 const resultOf=(r,e)=>e?checks.get(`${r.id}|${e.id}|${r.asserts}`):null;

 function ruleEditor(rule){
  const name=h('input',{type:'text',class:'bf-input','aria-label':t('bfRuleName'),placeholder:t('bfRuleName'),value:rule.name||''});
  const method=h('select',{class:'bf-input bf-method','aria-label':t('bfRuleMethod')},...METHODS.map(m=>h('option',{value:m},m||t('bfRuleAny'))));method.value=rule.method||'';
  const match=h('input',{type:'text',class:'bf-input','aria-label':t('bfRuleMatch'),placeholder:'/oauth2/v1/token',value:rule.match||''});
  const asserts=h('textarea',{class:'bf-input bf-asserts','aria-label':t('bfRuleAsserts'),placeholder:'res.status: eq 200\nres.body.access_token: isString',rows:'3',spellcheck:'false'});asserts.value=rule.asserts||'';
  const done=keep=>{
   if(keep){
    if(!match.value.trim()){match.focus();return;}
    const out={id:rule.id,name:name.value.trim()||`${method.value||'*'} ${match.value.trim()}`,method:method.value,match:match.value.trim(),asserts:asserts.value};
    const i=flow.watch.findIndex(r=>r.id===rule.id);if(i<0)flow.watch.push(out);else flow.watch[i]=out;save();
   }
   editing=null;render();
  };
  const box=h('div',{class:'bf-rule-edit',role:'group','aria-label':t('bfEdit')},
   h('div',{class:'bf-row'},method,match),name,h('label',{class:'bf-field'},h('span',{},t('bfRuleAsserts')),asserts),
   h('div',{class:'bf-row bf-end'},rule.isNew?null:h('button',{type:'button',class:'bf-mini danger',onClick:()=>{flow.watch=flow.watch.filter(r=>r.id!==rule.id);save();editing=null;render();}},t('bfRemove')),
    h('button',{type:'button',class:'bf-mini',onClick:()=>done(false)},t('bfCancel')),h('button',{type:'button',class:'bf-mini primary',onClick:()=>done(true)},t('bfSave'))));
  requestAnimationFrame(()=>(rule.isNew&&!rule.match?match:name).focus());
  return box;
 }
 function renderPinned(){
  const rows=flow.watch.map(r=>{
   if(editing?.id===r.id)return ruleEditor(editing);
   const hits=matchesOf(r),last=hits.at(-1),res=resultOf(r,last?.done?last:null);
   const passed=res?res.filter(x=>x.passed).length:0,failed=res?res.length-passed:0;
   const row=h('div',{role:'listitem',class:`bf-pin${last?' is-hit':''}${failed?' has-fail':res?.length?' has-pass':''}`},
    h('button',{type:'button',class:'bf-pin-main',disabled:!last,onClick:()=>last&&openDetail(last.id,r)},
     h('span',{class:'bf-method'},r.method||'ANY'),
     h('span',{class:'bf-pin-text'},h('strong',{},r.name||r.match),h('small',{},r.match)),
     last?h('span',{class:`bf-code ${statusClass(last)}`},statusText(last,t)):h('span',{class:'bf-wait'},t('bfWaiting')),
     hits.length>1?h('span',{class:'bf-count'},t('bfCount',hits.length)):null,
     res?.length?h('span',{class:`bf-asserts-pill ${failed?'is-bad':'is-ok'}`,title:res.map(x=>`${x.passed?'✓':'✗'} ${x.expression} ${x.assertion}`).join('\n')},failed?`✗ ${failed}/${res.length}`:`✓ ${passed}/${res.length}`):null),
    h('button',{type:'button',class:'bf-icon',title:t('bfEdit'),'aria-label':`${t('bfEdit')}: ${r.name}`,onClick:()=>{editing={...r};render();}},'✎'));
   return row;
  });
  if(editing?.isNew)rows.push(ruleEditor(editing));
  pinnedList.replaceChildren(...(rows.length?rows:[h('p',{class:'bf-empty'},t('bfPinnedEmpty'))]));
 }
 function renderList(){
  const shown=entries.filter(visible),hiddenCount=entries.filter(ignored).length;
  ignoredBtn.hidden=!flow.ignore.length;ignoredBtn.textContent=t('bfIgnored',hiddenCount);ignoredBtn.title=t('bfIgnoredHint',flow.ignore.join(', '));
  const frag=document.createDocumentFragment();
  for(const e of shown){
   const rules=rulesOf(e),{host,path}=shortUrl(mU(e.url));
   frag.append(h('div',{role:'listitem',class:`bf-req${rules.length?' is-pinned':''}${selected===e.id?' is-selected':''}`,dataset:{id:String(e.id)}},
    h('button',{type:'button',class:'bf-req-main',onClick:()=>openDetail(e.id,rules[0]||null)},
     h('span',{class:'bf-method'},e.method),h('span',{class:`bf-code ${statusClass(e)}`},statusText(e,t)),
     h('span',{class:'bf-path',title:mU(e.url)},path,h('small',{},host)),
     rules.length?h('span',{class:'bf-tag'},rules[0].name):h('span',{class:'bf-type'},e.type),
     h('span',{class:'bf-ms'},e.ms!=null?`${e.ms} ms`:'')),
    ignored(e)?h('button',{type:'button',class:'bf-icon bf-pin-btn',title:t('bfUnignore'),'aria-label':t('bfUnignore'),onClick:()=>{flow.ignore=flow.ignore.filter(x=>x!==hostOf(e.url));save();renderList();}},'↺')
     :h('button',{type:'button',class:'bf-icon bf-pin-btn',title:t('bfIgnore',hostOf(e.url)),'aria-label':t('bfIgnore',hostOf(e.url)),onClick:()=>{flow.ignore.push(hostOf(e.url));save();renderList();}},'⊘'),
    rules.length?null:h('button',{type:'button',class:'bf-icon bf-pin-btn',title:t('bfPin'),'aria-label':t('bfPin'),onClick:()=>{const r={id:newId(),...ruleFromEntry(e)};flow.watch.push(r);save();render();}},'📌')));
  }
  list.replaceChildren(frag.childNodes.length?frag:h('p',{class:'bf-empty'},t(running?'bfNoRequests':'bfStatusOff')));
  if(stickBottom)list.scrollTop=list.scrollHeight;
 }
 function renderStatus(){
  openBtn.textContent=t(running?'bfRestart':'bfOpen');stopBtn.hidden=!running;
  status.classList.toggle('is-on',running);status.classList.toggle('is-error',!!info.error);
  status.textContent=info.starting?t('bfStatusStarting'):info.error?t('bfError',info.error):running?t('bfStatusOn',info.browser||'Chrome',entries.length):t('bfStatusOff');
 }
 function render(){renderStatus();renderPinned();renderList();if(selected&&!detailBox.hidden)renderDetail();}

 // detalhe de uma requisição: resposta, requisição e asserções (do destaque que ela casa)
 let detailRule=null,detailTab='res';
 async function openDetail(id,rule){
  selected=id;detailRule=rule;detailTab=rule&&String(rule.asserts||'').trim()?'asserts':'res';
  details.delete(id);await ensureDetail(id);if(closed)return;
  main.hidden=true;detailBox.hidden=false;renderDetail();renderList();
  detailBox.querySelector('.bf-back')?.focus();
 }
 function closeDetail(){selected=null;detailBox.hidden=true;main.hidden=false;renderList();}
 function headersTable(list){
  const shown=reveal?list:maskHeaders(list);
  return shown.length?h('table',{class:'bf-headers'},h('tbody',{},...shown.map(([k,v])=>h('tr',{},h('th',{},k),h('td',{},v))))):h('p',{class:'bf-empty'},t('bfNoBody'));
 }
 function bodyBlock(text,mime){
  if(text==null||text==='')return h('p',{class:'bf-empty'},t('bfNoBody'));
  const shown=reveal?text:maskBody(text,mime);
  return bodyUi.mount({bodyText:shown,contentType:mime,headers:[],status:200,size:shown.length}).el;
 }
 function renderDetail(){
  const d=details.get(selected)||entries.find(e=>e.id===selected);if(!d){closeDetail();return;}
  const reqType=(d.reqHeaders||[]).find(([k])=>/^content-type$/i.test(k))?.[1]||'';
  const rule=detailRule,res=rule&&String(rule.asserts||'').trim()&&d.done?checkRule(rule,d):null;
  const tabs=[['res',t('bfResponse')],['req',t('bfRequest')],...(res?[['asserts',`${t('bfAsserts')} ${res.filter(x=>x.passed).length}/${res.length}`]]:[])];
  if(!tabs.some(([k])=>k===detailTab))detailTab='res';
  const tabBar=h('div',{class:'bf-tabs',role:'tablist'},...tabs.map(([k,label])=>h('button',{type:'button',role:'tab','aria-selected':String(k===detailTab),class:k===detailTab?'is-active':'',onClick:()=>{detailTab=k;renderDetail();}},label)));
  let body;
  if(detailTab==='res')body=h('div',{},h('h4',{},t('bfHeaders')),headersTable(d.resHeaders||[]),h('h4',{},t('bfBody')),d.resEncoded?h('p',{class:'bf-empty'},t('bfBinary')):bodyBlock(d.resBody,d.mime));
  else if(detailTab==='req')body=h('div',{},h('h4',{},t('bfHeaders')),headersTable(d.reqHeaders||[]),h('h4',{},t('bfBody')),bodyBlock(d.reqBody,reqType));
  else body=h('ul',{class:'bf-assert-list'},...res.map(x=>h('li',{class:x.passed?'is-ok':'is-bad'},h('span',{'aria-hidden':'true'},x.passed?'✓':'✗'),h('code',{},`${x.expression}: ${x.assertion}`),x.passed?null:h('small',{},x.error||''))));
  detailBox.replaceChildren(...[
   h('div',{class:'bf-detail-head'},h('button',{type:'button',class:'bf-mini bf-back',onClick:closeDetail},t('bfBack')),
    rule?h('span',{class:'bf-tag'},rule.name):null),
   h('div',{class:'bf-detail-title'},h('span',{class:'bf-method'},d.method),h('span',{class:`bf-code ${statusClass(d)}`},`${statusText(d,t)} ${d.statusText||''}`.trim()),d.ms!=null?h('span',{class:'bf-ms'},`${d.ms} ms`):null),
   h('p',{class:'bf-detail-url'},mU(d.url)),
   d.redirectedTo?h('p',{class:'bf-redirect'},t('bfRedirect',mU(d.redirectedTo))):null,
   reveal?null:h('p',{class:'bf-masked'},t('bfMasked')),
   tabBar,h('div',{class:'bf-detail-body'},body)].filter(Boolean));
 }

 async function poll(){
  if(closed)return;
  try{
   const data=await api('GET',`?rev=${rev}`);
   const was=running;running=data.running;info=data;
   if(!data.unchanged){entries=data.entries;rev=data.rev;renderList();renderPinned();evaluate();}
   if(was!==running||!data.unchanged)renderStatus();
  }catch{}
  timer=setTimeout(poll,running?600:1500);
 }
 async function start(){
  flow.url=urlInput.value.trim();save();
  if(!/^https?:\/\//i.test(flow.url)){info={error:t('bfUrlInvalid')};renderStatus();urlInput.focus();return;}
  info={starting:true};renderStatus();details.clear();checks.clear();selected=null;closeDetail();
  // a janela do navegador abre ao lado do mapa, do lado oposto ao painel
  const left=Math.max(0,(window.screenX||0)+40),top=Math.max(0,(window.screenY||0)+90);
  try{info=await api('POST','/start',{url:flow.url,window:{width:520,height:Math.min(900,Math.max(560,(window.outerHeight||900)-140)),left,top}});running=true;rev=-1;stickBottom=true;}
  catch(e){info={error:e.message};running=false;}
  render();clearTimeout(timer);poll();
 }
 async function stop(){try{info=await api('POST','/stop');}catch{}running=false;render();}
 render();poll();
 return {panel,start,stop};
}
