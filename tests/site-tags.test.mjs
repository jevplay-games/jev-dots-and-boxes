/** The Google Tag Manager loader (public/site-tags.js), its page policy and the events (public/track.js), offline: nothing here contacts Google. */
import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {environment,Client} from './helpers.mjs';import {openPage,closePage,memoryStorage,until} from './page-dom.mjs';
import worker from '../src/worker.js';
const read=name=>readFile(new URL('../public/'+name,import.meta.url),'utf8');
const loader=await read('site-tags.js'),html=await read('index.html'),script=new URL('../public/game.js',import.meta.url).href;
const LIVE='https://dots-and-boxes.jevplay.games/';
function load(href,referrer=''){
  const scripts=[],window={};
  vm.runInNewContext(loader,{window,location:{href},document:{referrer,createElement:()=>({}),head:{append:s=>scripts.push(s.src)}},URL,URLSearchParams,Date});
  // Array.from: the loader pushes the arguments object, as gtag.js requires.
  return {scripts,layer:window.dataLayer&&JSON.parse(JSON.stringify(window.dataLayer.map(e=>e.length===undefined?e:Array.from(e))))};
}

test('the loader is in the head before every module and is the only place with the container id',async()=>{
  assert.ok(html.indexOf('<script src="/site-tags.js"></script>')>0&&html.indexOf('/site-tags.js')<html.indexOf('type="module"'));
  assert.equal(html.match(/GTM-|googletagmanager/g),null,'no inline snippet and no noscript frame');
  assert.equal(loader.match(/GTM-[A-Z0-9]+/g).length,1);
  for(const file of ['game.js','reports.js','track.js'])assert.doesNotMatch(await read(file),/GTM-/);
});
test('the loader runs on the live host only, and never for a Discord Activity',()=>{
  for(const href of ['http://127.0.0.1:8787/','https://box-score.jevplay.games/','https://jevplay.games/','https://dots-and-boxes.jevplay.games.evil.example/','https://123.discordsays.com/?frame_id=1',LIVE+'?frame_id=1&instance_id=2'])
    assert.deepEqual(load(href),{scripts:[],layer:undefined},href);
  assert.deepEqual(load(LIVE).scripts,['https://www.googletagmanager.com/gtm.js?id=GTM-PK3C7KPB']);
});
test('consent defaults come first, then the cleaned address, then the container',()=>{
  const {layer}=load(LIVE+'?utm_source=x&auth=denied&launch=SECRET&utm_campaign=y#reports/SECRET','https://ref.example/private?q=SECRET');
  assert.deepEqual(layer.map(e=>Array.isArray(e)?e.slice(0,2).map(v=>typeof v==='string'?v:'values').join(' '):Object.keys(e).join(' ')),
    ['consent default','consent default','set values','page_location page_referrer','gtm.start event']);
  for(const [,,values] of layer.slice(0,2))for(const ad of ['ad_storage','ad_user_data','ad_personalization'])assert.equal(values[ad],'denied');
  assert.equal(layer[0][2].analytics_storage,'granted');assert.equal(layer[0][2].region,undefined);
  assert.equal(layer[1][2].analytics_storage,'denied');assert.equal(new Set(layer[1][2].region).size,32);
  for(const code of ['DE','FR','IS','LI','NO','GB','CH'])assert.ok(layer[1][2].region.includes(code),code);
  const page={page_location:LIVE+'?utm_source=x&utm_campaign=y',page_referrer:'https://ref.example'};
  assert.deepEqual(layer[2],['set',page]);assert.deepEqual(layer[3],page);assert.doesNotMatch(JSON.stringify(layer),/SECRET|private/);
});
test('the referrer keeps its path only for this site',()=>{
  assert.equal(load(LIVE,LIVE+'x?code=1#y').layer[3].page_referrer,LIVE+'x');
  assert.equal(load(LIVE,'https://jevplay.games/a?b=1').layer[3].page_referrer,'https://jevplay.games');
  assert.equal(load(LIVE).layer[3].page_referrer,'');
});
test('only pages outside Discord may load Google, and nothing inline is allowed',async()=>{
  const env=environment(),csp=async path=>(await worker.fetch(new Request(env.APP_ORIGIN+path),env)).headers.get('content-security-policy');
  assert.equal(await csp('/'),"default-src 'self'; script-src 'self' https://www.googletagmanager.com; style-src 'self'; img-src 'self' data: https://www.googletagmanager.com https://*.google-analytics.com; connect-src 'self' https://www.googletagmanager.com https://*.google-analytics.com; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  assert.doesNotMatch(await csp('/?frame_id=1'),/google/);assert.doesNotMatch(await csp('/api/health'),/google/);env.DB.close();
});

// ---- Events: the real page against the real Worker handler, with the provider stubbed. ----
const KEYS=['event','game_name','opponent','difficulty','ranked','result','method','content_type','content_id','export_format','results_count'];
const used=e=>Object.fromEntries(Object.entries(e).filter(([,v])=>v!==undefined));
const START={event:'game_start',game_name:'dots-and-boxes',opponent:'jev',difficulty:'easy',ranked:false},FINISH={...START,event:'game_finish'};
async function player(t,extra={},{tags=true}={}){
  const env=environment(extra),client=new Client(env),v={env,client,events:[],intercept:null,localStorage:memoryStorage()};
  v.localStorage.setItem('dots-preferences','{"difficulty":"easy"}');
  t.after(()=>{closePage();delete globalThis.dataLayer;env.DB.close();});
  v.serve=async(path,init={})=>{
    const forced=await v.intercept?.(path,init);if(forced)return forced;
    const jobs=[],r=await worker.fetch(new Request(env.APP_ORIGIN+path,{...init,headers:{...init.headers,cookie:client.cookie,...(init.method==='POST'?{origin:env.APP_ORIGIN}:{})}}),env,{waitUntil:p=>jobs.push(p)});await Promise.all(jobs);
    const set=r.headers.get('set-cookie');if(set)client.cookie=set.split(';')[0];return r;
  };
  v.open=async(options={})=>{if(tags)globalThis.dataLayer=v.events;return openPage({html,script,origin:env.APP_ORIGIN,fetch:v.serve,localStorage:v.localStorage,workers:url=>new URL('../public'+url,import.meta.url).href,...options});};
  v.take=()=>{const all=v.events.splice(0);for(const e of all)assert.deepEqual(Object.keys(e),KEYS,'every push sets every key');return all.map(used);};
  return v;
}
const lines=page=>page.$('board').querySelectorAll('.available').filter(b=>!b.disabled),drawn=page=>40-page.$('board').querySelectorAll('.available').length;
const playable=page=>until(()=>!page.$('new-game').disabled&&lines(page).length&&page.text('eligibility')!=='READY TO PLAY','a started, playable board');
const settled=page=>until(()=>!page.$('new-game').disabled,'the reply');
async function draw(page){const n=drawn(page);lines(page)[0].click();await until(()=>drawn(page)>n,'the line');await settled(page);}
async function playOut(page){while(drawn(page)<40)await draw(page);const {human,jev}={human:Number(page.text('human-score')),jev:Number(page.text('jev-score'))};return human>jev?'win':human<jev?'loss':'draw';}
/** track.js as a newly loaded page has it: nothing seen yet. */
const fresh=()=>import(`../public/track.js?page=${Math.random()}`);

test('a server match reports one start at the first confirmed line and one finish',async t=>{
  const v=await player(t),page=await v.open();await playable(page);
  assert.deepEqual(v.take(),[],'opening the page starts a match but nobody has played');
  v.intercept=path=>/step$/.test(path)?Response.json({error:'x',message:'x'},{status:400}):null;
  lines(page)[0].click();await settled(page);assert.deepEqual(v.take(),[],'a refused line reports nothing');v.intercept=null;
  await draw(page);assert.deepEqual(v.take(),[START]);
  const result=await playOut(page);assert.deepEqual(v.take(),[{...FINISH,result}]);
  page.emit('visibilitychange');await new Promise(r=>setTimeout(r,60));assert.deepEqual(v.take(),[],'reading the finished match again');
});
test('a reload repeats neither event, and a resumed match still reports its finish',async t=>{
  const v=await player(t);await v.client.init();let {body:m}=await v.client.create({mode:'jev'});
  const full=async()=>(await v.client.request(`/api/matches/${m.id}/export?format=json`)).body;
  const opened=await full();m=(await v.client.step(m,'human_move',0)).body;const played=await full();
  await v.client.step(m,'resign');const over=await full();
  globalThis.dataLayer=v.events;globalThis.localStorage=memoryStorage();
  let page=await fresh();page.trackMatch(played);page.trackMatch(played);assert.deepEqual(v.take(),[],'resumed after the first line');
  page.trackMatch(over);page.trackMatch(over);assert.deepEqual(v.take(),[{...FINISH,result:'resigned'}]);
  page=await fresh();page.trackMatch(over);assert.deepEqual(v.take(),[],'already over when the page loads');
  // Two tabs that both saw the match before the first line.
  globalThis.localStorage=memoryStorage();const tabs=[await fresh(),await fresh()];
  for(const state of [opened,played,over])for(const tab of tabs)tab.trackMatch(state);
  assert.deepEqual(v.take(),[START,{...FINISH,result:'resigned'}]);
});
test('conceding for a new game, and running out of time, have their own results; an unplayed match has no finish',async t=>{
  const v=await player(t),page=await v.open();await playable(page);
  const concede=async()=>{const n=await v.env.DB.prepare('SELECT COUNT(*) AS n FROM matches').first('n');page.$('confirm-new').click();await until(async()=>await v.env.DB.prepare('SELECT COUNT(*) AS n FROM matches').first('n')>n,'a new match');await playable(page);};
  await concede();assert.deepEqual(v.take(),[]);
  await draw(page);await concede();assert.deepEqual(v.take(),[START,{...FINISH,result:'resigned'}]);
  await draw(page);await v.env.DB.prepare("UPDATE matches SET expires_at=1,record_json=json_set(record_json,'$.expiresAt',1) WHERE status='active'").run();
  page.emit('visibilitychange');await until(()=>v.events.length===2,'the expired match');assert.deepEqual(v.take(),[START,{...FINISH,result:'expired'}]);
});
test('a match keeps the opponent it was opened with when Jev becomes unavailable',async t=>{
  const v=await player(t,{FETCH:async()=>new Response('',{status:401})}),page=await v.open();await playable(page);
  await draw(page);assert.equal(page.text('opponent-name'),'Local');const result=await playOut(page);
  assert.deepEqual(v.take(),[START,{...FINISH,result}]);
});
test('browser practice reports the local opponent, and a ranked match says so',async t=>{
  const v=await player(t);v.intercept=()=>Response.json({error:'x'},{status:503});
  const page=await v.open();await playable(page);await draw(page);page.$('confirm-new').click();await until(()=>v.events.length===2,'the concession');
  assert.deepEqual(v.take(),[{...START,opponent:'local'},{...FINISH,opponent:'local',result:'resigned'}]);closePage();
  const {trackMatch}=await fresh(),edges=Array(40).fill(null),m={id:'r',status:'active',mode:'jev',difficulty:'hard',requestedRanked:true,ranked:true,state:{edges}};globalThis.dataLayer=v.events;
  trackMatch({...m,preview:true,state:{edges:[0]}});trackMatch(m);trackMatch({...m,state:{edges:[1]}});assert.deepEqual(v.take(),[],'the waiting board and the opponent’s opening are not a start');
  trackMatch({...m,ranked:false,state:{edges:[1,0]}});assert.deepEqual(v.take(),[{...START,difficulty:'hard',ranked:true}]);
});
test('reports and exports: chosen by the player, once, with no value left over and no private data',async t=>{
  const v=await player(t),page=await v.open();await playable(page);await draw(page);v.take();
  URL.createObjectURL??=()=>'blob:test';
  for(const id of ['view-tab-reports','view-tab-reports','report-tab-timeline','report-tab-timeline','subject-change'])page.$(id).click();
  await until(()=>page.$('matches-panel').querySelector('[data-open-match]'),'my matches');
  const report=content_id=>({event:'select_content',game_name:'dots-and-boxes',content_type:'report',content_id});
  assert.deepEqual(v.take(),[report('record'),report('timeline'),report('matches')]);
  for(const f of page.windowListeners.popstate){globalThis.location.hash='#reports/log';f();}assert.deepEqual(v.take(),[],'Back is not a choice of report');
  const press=async format=>{page.document.querySelector(`[data-export="${format}"]`).click();await until(()=>v.events.length,'the export');return v.take();};
  for(const [format,export_format] of [['json','json'],['jsonl','jsonl'],['replay','json'],['moves','csv']])assert.deepEqual(await press(format),[{event:'export_data',game_name:'dots-and-boxes',export_format}]);
  await v.open({hash:'#reports/log'});assert.deepEqual(v.take(),[],'a link to a report');
});
test('a sign-in is reported once, on the return from Discord, and an abandoned one never',async t=>{
  const v=await player(t,{DISCORD_CLIENT_ID:'123456789012345678',DISCORD_CLIENT_SECRET:'fixture',DISCORD_PUBLIC_KEY:'fixture'});let page=await v.open();await playable(page);
  page.$('login').click();await until(()=>/\/api\/auth\/discord$/.test(globalThis.location.href),'the way to Discord');assert.equal(sessionStorage.getItem('dots-login-started'),'1');assert.deepEqual(v.take(),[]);
  const {loginStarted,loginSettled}=await fresh();
  loginSettled(false);loginSettled(true);assert.deepEqual(v.take(),[],'abandoned');
  loginStarted();loginSettled(true);loginSettled(true);assert.deepEqual(v.take(),[{event:'login',game_name:'dots-and-boxes',method:'Discord'}]);
  await v.client.user();page=await v.open();await playable(page);assert.deepEqual(v.take(),[],'already signed in');
});
test('without the loader the page plays and nothing is recorded',async t=>{
  const v=await player(t,{},{tags:false}),page=await v.open();await playable(page);await draw(page);
  assert.equal(globalThis.dataLayer,undefined);assert.equal(v.localStorage.getItem('dots-counted'),null);
});
