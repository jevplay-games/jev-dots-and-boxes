/** The real page script against the real Worker and database (provider and Discord stubbed): what a visitor meets on opening the page. */
import test from 'node:test';import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {environment,Client} from './helpers.mjs';import {openPage,closePage,memoryStorage,until} from './page-dom.mjs';
import worker from '../src/worker.js';import {sha256} from '../public/analytics.js';
const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8'),script=new URL('../public/game.js',import.meta.url).href;
async function visitor(t,extra={}){
  const env=environment(extra),client=new Client(env),v={env,client,log:[],provider:0,intercept:null,localStorage:memoryStorage()};
  const answer=env.FETCH;env.FETCH=(...a)=>{v.provider++;return answer(...a);};t.after(()=>{closePage();env.DB.close();});
  v.serve=async(path,init)=>{
    const forced=await v.intercept?.(path,init);if(forced)return forced;
    const jobs=[],response=await worker.fetch(new Request(env.APP_ORIGIN+path,{...init,headers:{...init.headers,cookie:client.cookie,...(init.method==='POST'?{origin:env.APP_ORIGIN}:{})}}),env,{waitUntil:p=>jobs.push(p)});await Promise.all(jobs);
    const set=response.headers.get('set-cookie');if(set)client.cookie=set.split(';')[0];
    v.log.push({path,method:init.method??'GET',status:response.status,body:init.body?JSON.parse(init.body):null});return response;
  };
  v.open=(options={})=>openPage({html,script,origin:env.APP_ORIGIN,fetch:v.serve,localStorage:v.localStorage,workers:url=>new URL('../public'+url,import.meta.url).href,...options});
  v.creates=()=>v.log.filter(e=>e.path==='/api/matches');
  v.matches=async()=>(await env.DB.prepare('SELECT record_json FROM matches ORDER BY created_at').all()).results.map(r=>JSON.parse(r.record_json));
  return v;
}
const lines=page=>page.$('board').querySelectorAll('.available').filter(b=>!b.disabled);
const playable=page=>until(()=>!page.$('new-game').disabled&&lines(page).length&&page.text('eligibility')!=='READY TO PLAY','a started, playable board');
const drawn=page=>40-page.$('board').querySelectorAll('.available').length;
async function drawsFirstLine(page){lines(page)[0].click();await until(()=>drawn(page)>=2&&lines(page).length,'a reply to the first line');}

test('a new guest can draw at once: one unranked match, no provider call until they move, and a reload rejoins it',async t=>{
  const v=await visitor(t),page=await v.open();await playable(page);
  assert.equal(v.creates().length,1);assert.equal(v.creates()[0].body.ranked,false);assert.equal(v.provider,0,'opening the page never calls Jev');
  assert.equal(page.$('new-dialog').open,false);assert.equal(page.text('eligibility'),'UNRANKED · Jev');
  await drawsFirstLine(page);const before=drawn(page);
  const again=await v.open();await until(()=>drawn(again)===before&&lines(again).length,'the same board');
  assert.equal((await v.matches()).length,1);
});
test('a signed-in player is never entered into a ranked match by opening the page',async t=>{
  const v=await visitor(t,{DISCORD_CLIENT_ID:'123456789012345678',DISCORD_CLIENT_SECRET:'fixture'});await v.client.user();
  const page=await v.open();await playable(page);
  assert.equal(page.$('ranked').disabled,false,'ranked stays available');assert.equal(page.$('ranked').checked,false);
  assert.deepEqual((await v.matches()).map(m=>[m.ranked,m.status]),[[false,'active']]);assert.equal(v.provider,0);
});
test('a reload while the opponent is deciding continues the match when the earlier request finishes it',async t=>{
  let release;const held=new Promise(r=>{release=r;}),v=await visitor(t,{FETCH:async()=>{await held;return new Response('',{status:401});}});
  const page=await v.open();await playable(page);lines(page)[0].click();await until(()=>v.provider===1,'the opponent request');
  const again=await v.open();await until(()=>v.log.some(e=>e.status===202),'the reloaded page to meet the pending decision');
  release();
  await until(()=>drawn(again)===2&&lines(again).length&&!again.$('new-game').disabled,'the board to come back to the player');
  assert.equal(v.provider,1,'the decision is not requested twice');assert.equal((await v.matches()).length,1);
  await drawsFirstLine(again);
});
test('a refused start becomes labeled browser practice instead of a dead board',async t=>{
  const v=await visitor(t);v.intercept=path=>path==='/api/matches'?Response.json({error:'rate_limited',message:'Request limit reached.'},{status:429}):null;
  const page=await v.open();await playable(page);
  assert.equal(page.text('eligibility'),'LOCAL PRACTICE');assert.equal(page.text('opponent-name'),'Local');assert.match(page.text('toast'),/Request limit reached.*not Jev/);
  await drawsFirstLine(page);assert.equal((await v.matches()).length,0);
});
test('a start whose answer was lost rejoins the match it created',async t=>{
  const v=await visitor(t);v.intercept=async(path,init)=>{if(path!=='/api/matches')return null;v.intercept=null;await v.serve(path,init);throw new TypeError('Failed to fetch');};
  const page=await v.open();await playable(page);
  assert.equal((await v.matches()).length,1);assert.equal(page.text('eligibility'),'UNRANKED · Jev');await drawsFirstLine(page);
});
test('a start with an unknown outcome that cannot be checked is left alone',async t=>{
  const v=await visitor(t);v.intercept=async path=>{if(path!=='/api/matches'&&v.log.length<1)return null;throw new TypeError('Failed to fetch');};
  const page=await v.open();await until(()=>page.text('toast')&&!page.$('new-game').disabled,'the failure to be shown');
  assert.equal(page.text('eligibility'),'READY TO PLAY');assert.equal(v.localStorage.getItem('dots-offline-match'),null);
});
test('an unavailable session check starts browser practice, and a finished practice board is not restored',async t=>{
  const v=await visitor(t);v.intercept=()=>Response.json({error:'x'},{status:503});
  let page=await v.open();await playable(page);assert.equal(page.text('eligibility'),'LOCAL PRACTICE');await drawsFirstLine(page);
  const saved=JSON.parse(v.localStorage.getItem('dots-offline-match')),count=drawn(page);
  page=await v.open();await playable(page);assert.equal(drawn(page),count,'unfinished practice resumes');
  assert.equal(JSON.parse(v.localStorage.getItem('dots-offline-match')).id,saved.id);
  page.$('new-game').click();page.$('confirm-new').click();await until(()=>JSON.parse(v.localStorage.getItem('dots-offline-match')).id!==saved.id,'a new practice board');
  const over=JSON.parse(v.localStorage.getItem('dots-offline-match'));over.status='forfeit';over.outcome='loss';v.localStorage.setItem('dots-offline-match',JSON.stringify(over));
  page=await v.open();await playable(page);assert.equal(drawn(page),0);
});
test('a match that ran out of time while the player was away is followed by a new one',async t=>{
  const v=await visitor(t);await v.client.init();const {body:m}=await v.client.create({mode:'jev'});
  await v.env.DB.prepare("UPDATE matches SET expires_at=1,record_json=json_set(record_json,'$.expiresAt',1) WHERE id=?").bind(m.id).run();
  const page=await v.open();await playable(page);
  assert.deepEqual((await v.matches()).map(x=>x.status),['forfeit','active']);assert.match(page.text('toast'),/24-hour/);
});
test('a community launch waits for the player, and an expired one does not block play',async t=>{
  const v=await visitor(t,{DISCORD_CLIENT_ID:'123456789012345678',DISCORD_CLIENT_SECRET:'fixture'}),s=await v.client.user(),hash=await sha256('a'.repeat(64));
  const launch=expires=>v.env.DB.prepare('INSERT OR REPLACE INTO discord_launches VALUES(?,?,?,?,?,?)').bind(hash,'111111','123456789012345678','222222','333333',expires).run();
  await launch(Date.now()+600000);await v.env.DB.prepare('UPDATE sessions SET pending_launch_hash=? WHERE token_hash=?').bind(hash,s.token_hash).run();
  await v.env.DB.prepare('UPDATE sessions SET context_json=?').bind(JSON.stringify({guildId:'222222',channelId:'333333',expiresAt:Date.now()+600000})).run();
  const page=await v.open();await until(()=>page.text('eligibility')==='READY TO PLAY'&&lines(page).length,'the waiting board');
  assert.equal(v.creates().length,0,'opening the page does not spend the launch');page.$('ranked').checked=true;await drawsFirstLine(page);
  const [m]=await v.matches();assert.equal(m.ranked,true);assert.equal(await v.env.DB.prepare('SELECT guild_id FROM matches').first('guild_id'),'222222');
  await v.client.step(m,'resign');closePage();
  await launch(1);await v.env.DB.prepare('UPDATE sessions SET context_json=NULL,pending_launch_hash=?').bind(hash).run();
  await playable(await v.open());
});
test('a ranked game started from the waiting board plays on when the opponent has the first turn',async t=>{
  const v=await visitor(t,{DISCORD_CLIENT_ID:'123456789012345678',DISCORD_CLIENT_SECRET:'fixture'});await v.client.user();
  const {body:first}=await v.client.create({mode:'jev',ranked:true,difficulty:'jev'});await v.client.step(first,'resign');
  await v.env.DB.prepare('UPDATE sessions SET context_json=?').bind(JSON.stringify({expiresAt:Date.now()+600000})).run();
  const page=await v.open();await until(()=>page.text('eligibility')==='READY TO PLAY'&&lines(page).length,'the waiting board');
  page.$('ranked').checked=true;lines(page)[0].click();await until(()=>drawn(page)>=1&&lines(page).length&&!page.$('new-game').disabled,'the opening move');
  assert.equal((await v.matches()).at(-1).state.firstPlayer,1);
});
test('opened outside Discord with a frame id, sign-in gives up instead of waiting for ever, and a late answer does nothing',async()=>{
  let late,authorized=0;globalThis.sdkReady=new Promise(r=>{late=r;});globalThis.sdkAuthorize=()=>{authorized++;};
  const stub='data:text/javascript,export class DiscordSDK{ready(){return globalThis.sdkReady}commands={authorize:globalThis.sdkAuthorize}}';
  const source=(await readFile(new URL('../public/activity.js',import.meta.url),'utf8')).replace('/vendor/discord-embedded-app-sdk.js',stub);
  const {signInWithDiscord}=await import('data:text/javascript,'+encodeURIComponent(source));
  await assert.rejects(signInWithDiscord(async()=>({clientId:'1'}),20),/did not answer/);
  late();await new Promise(r=>setTimeout(r,20));assert.equal(authorized,0);
});
