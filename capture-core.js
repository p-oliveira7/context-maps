/* Navegador com captura: regras sem DOM (testáveis em Node) — que requisição casa com cada destaque, segredos mascarados
   para a tela de apresentação e o escopo das asserções (o mesmo formato do cliente de API: res.status, res.body.x...). */
import {runAssertions} from './assertions.js?v=1';

export const SECRET_HEADER=/^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|x-auth-token|x-access-token|x-csrf-token|x-xsrf-token|x-okta-session-id)$/i;
export const SECRET_KEY=/(pass(word|wd)?$|secret|token$|assertion|code_verifier|^code$|credential|api[-_]?key|^otp$|^pin$|^sid$|session(id|token)?$|cookie|sessiontoken|statetoken|^passcode$)/i;
const DOTS='••••••';

/** valor escondido: começo curto (para reconhecer o token) + pontos */
export function maskValue(v){const s=String(v??'');if(!s)return s;return s.length>=16?`${s.slice(0,6)}…${DOTS}`:DOTS;}
const maskCookies=v=>String(v).split(/;\s*/).map(part=>{const i=part.indexOf('=');if(i<0)return part;const k=part.slice(0,i);return /^(path|domain|expires|max-age|samesite|priority)$/i.test(k.trim())?part:`${k}=${DOTS}`;}).join('; ');
/** [[nome, valor]] com os cabeçalhos sensíveis escondidos */
export function maskHeaders(headers){
 return (headers||[]).map(([k,v])=>!SECRET_HEADER.test(k)?[k,/^(location|content-location|referer|link)$/i.test(k)||/^https?:\/\//i.test(String(v))?maskUrl(v):v]:/cookie/i.test(k)?[k,maskCookies(v)]:[k,/^(bearer|basic)\s/i.test(v)?`${v.split(/\s/)[0]} ${maskValue(v.split(/\s+/)[1])}`:maskValue(v)]);
}
function maskDeep(value){
 if(Array.isArray(value))return value.map(maskDeep);
 if(value&&typeof value==='object'){const out={};for(const [k,v] of Object.entries(value))out[k]=SECRET_KEY.test(k)&&(typeof v==='string'||typeof v==='number')?maskValue(v):maskDeep(v);return out;}
 return value;
}
const maskParams=text=>String(text).replace(/(^|[?&#])([^=&#?]+)=([^&#]*)/g,(m,sep,k,v)=>{let key=k;try{key=decodeURIComponent(k);}catch{}return SECRET_KEY.test(key)&&v?`${sep}${k}=${DOTS}`:m;});
/** corpo (JSON, formulário ou texto) com os campos sensíveis escondidos */
export function maskBody(text,mime=''){
 if(text==null||text==='')return text;
 const s=String(text);
 if(/json/i.test(mime)||/^\s*[[{]/.test(s)){try{return JSON.stringify(maskDeep(JSON.parse(s)),null,2);}catch{}}
 if(/x-www-form-urlencoded/i.test(mime)||/^[\w.%-]+=[^\s]*(&[\w.%-]+=[^\s]*)*$/.test(s.trim()))return maskParams(s);
 return s.replace(/("(?:[^"\\]|\\.)*")\s*:\s*"((?:[^"\\]|\\.)*)"/g,(m,k,v)=>SECRET_KEY.test(k.slice(1,-1))?`${k}: "${DOTS}"`:m);
}
/** URL com parâmetros sensíveis (code, access_token, id_token...) escondidos, na query e no fragmento */
export function maskUrl(url){const s=String(url||'');const i=s.search(/[?#]/);return i<0?s:s.slice(0,i)+maskParams(s.slice(i));}

const globRe=glob=>new RegExp(`^${glob.split('*').map(p=>p.replace(/[.+?^${}()|[\]\\]/g,'\\$&')).join('.*')}$`,'i');
/**
 * a requisição casa com o destaque? rule = {method, match}
 * match: "/oauth2/v1/token" (pedaço da URL), "*\/oauth2/*\/token" (com * casa a URL inteira) ou "/v1/users/*" (começando
 * com / e com *, casa o caminho). Método vazio = qualquer um.
 */
export function matchRule(rule,entry){
 if(!rule||!entry)return false;
 const method=String(rule.method||'').trim().toUpperCase();
 if(method&&method!==String(entry.method||'').toUpperCase())return false;
 const pattern=String(rule.match||'').trim();if(!pattern)return false;
 const url=String(entry.url||'');
 if(!pattern.includes('*'))return url.toLowerCase().includes(pattern.toLowerCase());
 let target=url;
 if(pattern.startsWith('/')){try{target=new URL(url).pathname;}catch{}}
 return globRe(pattern).test(target);
}
/** destaque sugerido a partir de uma requisição capturada: método + caminho (sem query) */
export function ruleFromEntry(entry){
 let pathname=entry.url;try{pathname=new URL(entry.url).pathname;}catch{}
 const tail=pathname.split('/').filter(Boolean).slice(-2).join('/')||pathname;
 return {name:`${entry.method} /${tail}`,method:entry.method,match:pathname,asserts:''};
}
/** "res.status: eq 200" (uma por linha) → entradas de assert no formato do cliente de API */
export function parseAssertLines(text){
 return String(text||'').split(/\r?\n/).map(l=>l.trim()).filter(l=>l&&!l.startsWith('#')).map(l=>{const i=l.indexOf(':');return i<0?{name:l,value:'',enabled:true}:{name:l.slice(0,i).trim(),value:l.slice(i+1).trim(),enabled:true};});
}
const parseMaybe=(text,mime)=>{if(text==null)return null;if(/json/i.test(mime||'')||/^\s*[[{]/.test(text)){try{return JSON.parse(text);}catch{}}return text;};
const headerObj=list=>Object.fromEntries((list||[]).map(([k,v])=>[String(k).toLowerCase(),v]));
/** escopo das asserções para uma requisição capturada (detalhe completo) */
export function scopeOf(d){
 const reqType=(d.reqHeaders||[]).find(([k])=>/^content-type$/i.test(k))?.[1]||'';
 return {res:{status:d.status,statusText:d.statusText||'',headers:headerObj(d.resHeaders),body:parseMaybe(d.resBody,d.mime),responseTime:d.ms,url:d.url},
  req:{method:d.method,url:d.url,headers:headerObj(d.reqHeaders),body:parseMaybe(d.reqBody,reqType)}};
}
export function checkRule(rule,detail){return runAssertions(parseAssertLines(rule.asserts),scopeOf(detail));}
/** host + caminho, curto para a lista */
export function shortUrl(url){try{const u=new URL(url);return {host:u.host,path:u.pathname+(u.search?'?…':'')};}catch{return {host:'',path:String(url||'')};}}
