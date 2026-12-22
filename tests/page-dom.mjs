// A small document for running the real page script in Node: it parses public/index.html and implements only the DOM
// the page uses. It proves startup logic, not layout, CSS, native focus or cookies. Those still need a real browser.
const VOID=new Set(['meta','link','input','img','br','hr','path','rect','circle']);
const parts=compound=>compound.match(/:not\([^)]*\)|\[[^\]]*\]|[#.]?[\w-]+|\*/g)??[];
function matches(el,compound){return parts(compound).every(p=>{
  if(p==='*')return true;if(p.startsWith(':not('))return !matches(el,p.slice(5,-1));
  if(p[0]==='#')return el.id===p.slice(1);if(p[0]==='.')return el.classList.contains(p.slice(1));
  if(p[0]==='['){const [,name,,value]=/^\[([\w-]+)(=["']?([^"'\]]*)["']?)?\]$/.exec(p);const got=name==='open'?(el.open?'':null):el.getAttribute(name);return value===undefined?got!==null:got===value;}
  return el.tagName===p.toUpperCase();});}
const selects=(el,selector)=>selector.split(',').some(one=>{const chain=one.trim().split(/\s+/);if(!matches(el,chain.pop()))return false;
  let up=el.parentElement;while(chain.length){const want=chain.pop();while(up&&!matches(up,want))up=up.parentElement;if(!up)return false;up=up.parentElement;}return true;});
export class Node{
  constructor(tag='#text',text=''){this.tagName=tag.toUpperCase();this.childNodes=[];this.parentElement=null;this.attributes=new Map();this.listeners={};this.style={};this.text=text;this.disabled=false;this.hidden=false;this.checked=false;this.open=false;
    const el=this;this.dataset=new Proxy({},{get:(_,k)=>el.getAttribute('data-'+String(k))??undefined,set:(_,k,v)=>{el.setAttribute('data-'+k,v);return true;}});
    const names=()=>(el.getAttribute('class')??'').split(/\s+/).filter(Boolean),put=list=>el.setAttribute('class',list.join(' '));
    this.classList={contains:n=>names().includes(n),add:(...n)=>put([...new Set([...names(),...n])]),remove:(...n)=>put(names().filter(x=>!n.includes(x))),toggle(n,on=!names().includes(n)){on?this.add(n):this.remove(n);return on;}};}
  get children(){return this.childNodes.filter(n=>n.tagName!=='#TEXT');}
  get childElementCount(){return this.children.length;}get firstChild(){return this.childNodes[0]??null;}
  get id(){return this.getAttribute('id')??'';}set id(v){this.setAttribute('id',v);}
  get className(){return this.getAttribute('class')??'';}set className(v){this.setAttribute('class',v);}
  get textContent(){return this.tagName==='#TEXT'?this.text:this.childNodes.map(n=>n.textContent).join('');}
  set textContent(v){this.replaceChildren(...(v===null||v===''?[]:[String(v)]));}
  getAttribute(n){return this.attributes.get(n)??null;}setAttribute(n,v){this.attributes.set(n,String(v));}removeAttribute(n){this.attributes.delete(n);}
  append(...items){for(const item of items){if(item?.tagName==='#FRAGMENT'){this.append(...item.childNodes.splice(0));continue;}const node=item instanceof Node?item:new Node('#text',String(item));node.parentElement=this;this.childNodes.push(node);}}
  replaceChildren(...items){for(const n of this.childNodes)n.parentElement=null;this.childNodes=[];this.append(...items);}
  *walk(){for(const c of this.children){yield c;yield* c.walk();}}
  querySelectorAll(s){return [...this.walk()].filter(e=>selects(e,s));}querySelector(s){return this.querySelectorAll(s)[0]??null;}
  closest(s){for(let e=this;e;e=e.parentElement)if(selects(e,s))return e;return null;}
  contains(n){for(;n;n=n.parentElement)if(n===this)return true;return false;}
  get options(){return this.querySelectorAll('option');}
  get value(){if(this.tagName==='SELECT'){const o=this.options;return (o.find(x=>x===this.picked)??o.find(x=>x.getAttribute('selected')!==null)??o[0])?.value??'';}return this.val??this.getAttribute('value')??(this.tagName==='OPTION'?this.textContent:'');}
  set value(v){if(this.tagName==='SELECT')this.picked=this.options.find(o=>o.value===String(v));else this.val=String(v);}
  addEventListener(type,fn){(this.listeners[type]??=[]).push(fn);}
  dispatch(type,event={}){const e={type,target:this,preventDefault(){},detail:1,...event};this['on'+type]?.(e);for(const fn of this.listeners[type]??[])fn(e);}
  click(){if(!this.disabled)this.dispatch('click');}focus(){globalThis.document.activeElement=this;}
  showModal(){this.open=true;}close(){this.open=false;}
}
function parse(html){
  const root=new Node('html');let at=root;
  for(const [,comment,close,tag,attrs,text] of html.replace(/<!doctype[^>]*>/i,'').matchAll(/(<!--[\s\S]*?-->)|<\/([\w-]+)>|<([\w-]+)((?:\s+[^\s=>/]+(?:=(?:"[^"]*"|'[^']*'|[^\s>]*))?)*)\s*\/?>|([^<]+)/g)){
    if(comment)continue;if(text!==undefined){if(text.trim())at.append(text);continue;}
    if(close){let e=at;while(e&&e.tagName!==close.toUpperCase())e=e.parentElement;if(e)at=e.parentElement??root;continue;}
    const el=new Node(tag);for(const [,k,v] of (attrs??'').matchAll(/([^\s=]+)(?:=["']?([^"']*)["']?)?/g)){el.setAttribute(k,v??'');if(['disabled','hidden','checked','open'].includes(k))el[k]=true;}
    at.append(el);if(!VOID.has(tag.toLowerCase()))at=el;
  }return root;
}
export const memoryStorage=()=>{const m=new Map();return {getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k)};};
const wait=globalThis.setTimeout;let live=null;
export const until=async(check,what,ms=8000)=>{for(const end=Date.now()+ms;;){const v=await check();if(v)return v;if(Date.now()>end)throw new Error(`timed out: ${what}`);await new Promise(r=>wait(r,10));}};
/** Opens the page. Opening another one is a reload: timers and unanswered requests of the previous page never come back. */
export async function openPage({html,script,origin,search='',hash='',fetch:serve,localStorage=memoryStorage(),workers}){
  const page={alive:true};if(live)live.alive=false;live=page;
  const root=parse(html),listeners={},set=(name,value)=>Object.defineProperty(globalThis,name,{value,configurable:true,writable:true});
  const document={documentElement:root,activeElement:root,visibilityState:'visible',hidden:false,createElement:t=>new Node(t),createElementNS:(_,t)=>new Node(t),createDocumentFragment:()=>new Node('#fragment'),
    getElementById:id=>[...root.walk()].find(e=>e.id===id)??null,querySelector:s=>root.querySelector(s),querySelectorAll:s=>root.querySelectorAll(s),addEventListener:(t,f)=>{(listeners[t]??=[]).push(f);}};
  document.body=root.querySelector('body');
  set('document',document);set('Node',Node);set('window',globalThis);set('localStorage',localStorage);set('sessionStorage',memoryStorage());
  const urls=[],windowListeners={},address={href:origin+'/'+search+hash,search,hash,pathname:'/',origin,reload(){}},put=url=>{address.hash=url.includes('#')?url.slice(url.indexOf('#')):'';};
  set('location',address);set('history',{replaceState(_s,_t,url){put(String(url));},pushState(_s,_t,url){urls.push(String(url));put(String(url));}});set('addEventListener',(t,f)=>{(windowListeners[t]??=[]).push(f);});
  set('Option',function Option(text,value){const o=new Node('option');o.append(text);o.setAttribute('value',value);return o;});set('confirm',()=>true);set('innerWidth',1024);set('innerHeight',768);
  set('setTimeout',(fn,ms,...a)=>{const t=wait(()=>{if(page.alive)fn(...a);},ms);if(ms>2000)t.unref();return t;});
  set('fetch',(path,init={})=>new Promise((resolve,reject)=>{const mine=f=>v=>{if(page.alive)f(v);};serve(String(path),init).then(mine(resolve),mine(reject));}));
  // Module workers run the shipped worker file itself, one instance per page.
  set('Worker',class{constructor(url){this.handlers=[];const scope={postMessage:data=>queueMicrotask(()=>{if(!page.alive)return;this.onmessage?.({data});for(const h of [...this.handlers])h({data});})};
      this.ready=(async()=>{set('self',scope);await import(`${workers(url)}?page=${Math.random()}`);return scope;})();}
    addEventListener(_,h){this.handlers.push(h);}removeEventListener(_,h){this.handlers=this.handlers.filter(x=>x!==h);}terminate(){}
    postMessage(data){void this.ready.then(s=>s.onmessage({data}));}});
  await import(`${script}?page=${Math.random()}`);
  const $=id=>document.getElementById(id);
  return {$,localStorage,document,urls,windowListeners,text:id=>$(id).textContent,emit:type=>{for(const f of listeners[type]??[])f({type});}};
}
export const closePage=()=>{if(live)live.alive=false;live=null;globalThis.setTimeout=wait;};
