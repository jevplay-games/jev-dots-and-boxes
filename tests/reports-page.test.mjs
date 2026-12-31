/** The Reports view in the real page, against the real Worker and database: switching, the running game, the Jev log and the evidence file. */
import test from 'node:test';import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {environment,Client} from './helpers.mjs';import {openPage,closePage,memoryStorage,until} from './page-dom.mjs';
import worker from '../src/worker.js';
const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8'),script=new URL('../public/game.js',import.meta.url).href;
async function visitor(t,extra={}){
  const env=environment(extra),client=new Client(env),v={env,client,log:[],fail:null};t.after(()=>{closePage();env.DB.close();});
  v.serve=async(path,init={})=>{
    if(v.fail?.(path))return Response.json({error:'unavailable',message:'Unavailable'},{status:503});
    const jobs=[],r=await worker.fetch(new Request(env.APP_ORIGIN+path,{...init,headers:{...init.headers,cookie:client.cookie,...(init.method==='POST'?{origin:env.APP_ORIGIN}:{})}}),env,{waitUntil:p=>jobs.push(p)});await Promise.all(jobs);
    const set=r.headers.get('set-cookie');if(set)client.cookie=set.split(';')[0];v.log.push({path,method:init.method??'GET',body:String(init.body??'')});return r;
  };
  v.open=(options={})=>openPage({html,script,origin:env.APP_ORIGIN,fetch:v.serve,localStorage:memoryStorage(),workers:url=>new URL('../public'+url,import.meta.url).href,...options});
  v.posts=()=>v.log.filter(e=>e.method==='POST').length;v.count=async(where='1=1')=>env.DB.prepare(`SELECT COUNT(*) AS n FROM matches WHERE ${where}`).first('n');return v;
}
const lines=page=>page.$('board').querySelectorAll('.available').filter(b=>!b.disabled),drawn=page=>40-page.$('board').querySelectorAll('.available').length;
const playable=page=>until(()=>!page.$('new-game').disabled&&lines(page).length&&page.text('eligibility')!=='READY TO PLAY','a started, playable board');
async function draw(page){const n=drawn(page);lines(page)[0].click();await until(()=>drawn(page)>n&&!page.$('new-game').disabled,'the reply');}
const board=page=>page.$('board').querySelectorAll('button').map(b=>b.className.replace(' fresh','')).join();
const press=(page,key)=>{for(let e=page.document.activeElement;e;e=e.parentElement)e.dispatch('keydown',{key,target:page.document.activeElement});};
const tab=async(page,name,check)=>{page.$(`report-tab-${name}`).click();await until(check,`the ${name} tab`);};
const reports=async page=>{page.$('view-tab-reports').click();await until(()=>/Win rate/.test(page.text('record-panel')),'my record');};
const button=(page,id,text)=>page.$(id).querySelectorAll('button').find(b=>b.textContent===text),turns=page=>page.$('log-panel').querySelectorAll('[data-turn]');
const clean=text=>assert.doesNotMatch(text,/undefined|NaN|\[object/);

test('Reports is its own view: the board is hidden, the match is untouched, and Play is ready for the next line',async t=>{
  const v=await visitor(t),page=await v.open();await playable(page);await draw(page);const before=board(page),posts=v.posts();
  assert.equal(page.$('reports').hidden,true);assert.equal(page.$('main').contains(page.$('board')),true);assert.equal(page.$('reports').contains(page.$('board')),false);
  await reports(page);assert.equal(page.$('main').hidden,true);assert.equal(page.$('reports').hidden,false);assert.equal(page.$('view-tab-reports').getAttribute('aria-selected'),'true');assert.equal(page.document.querySelector('.jv-skip').getAttribute('href'),'#reports');assert.equal(page.urls.at(-1),'#reports/record');
  assert.match(page.text('record-panel'),/No data/);assert.match(page.text('record-panel'),/1 unfinished/);clean(page.text('record-panel'));
  lines(page)[0].click();await new Promise(r=>setTimeout(r,60));assert.equal(board(page),before,'a line cannot be drawn on the hidden board');
  page.$('view-tab-play').click();assert.equal(board(page),before);assert.ok(page.document.activeElement.classList.contains('available'));assert.equal(v.posts(),posts,'looking at reports changes nothing on the server');
  await draw(page);assert.equal(await v.count(),1);assert.equal(await v.count("status='active'"),1);
});
test('the view tabs work with the arrow keys and Back, and a link to Reports still starts the game underneath',async t=>{
  const v=await visitor(t),page=await v.open({hash:'#reports/log'});await until(()=>/No opponent turns yet|no match to show|\d+ opponent turn/.test(page.text('log-panel')),'the log');await until(async()=>await v.count()===1,'the guest match, started without a click');
  assert.equal(page.$('main').hidden,true);assert.equal(page.$('report-tab-log').getAttribute('aria-selected'),'true');
  page.$('view-tab-reports').focus();press(page,'ArrowLeft');assert.equal(page.$('main').hidden,false);assert.equal(page.document.activeElement.id,'view-tab-play');assert.equal(page.$('view-tab-reports').getAttribute('tabindex'),'-1');
  globalThis.location.hash='#reports/matches';for(const f of page.windowListeners.popstate)f();await until(()=>page.$('matches-panel').querySelectorAll('[data-open-match]').length===1,'matches');assert.equal(page.$('reports').hidden,false);
  page.$('report-tab-matches').focus();press(page,'ArrowRight');assert.equal(page.document.activeElement.id,'report-tab-leaderboard');assert.equal(page.$('leaderboard-panel').hidden,false);assert.equal(page.$('matches-panel').hidden,true);press(page,'End');assert.equal(page.document.activeElement.id,'report-tab-replay');
});
test('a decision can be inspected, flagged, reviewed and saved, and the file is not sent',async t=>{
  const v=await visitor(t),page=await v.open();await playable(page);for(let i=0;i<2;i++)await draw(page);
  let saved=null;const make=URL.createObjectURL;URL.createObjectURL=blob=>{saved=blob;return 'blob:fixture';};t.after(()=>{URL.createObjectURL=make;});
  await reports(page);await tab(page,'log',()=>turns(page).length>=2);assert.match(page.text('log-panel'),/decided by Jev/);const posts=v.posts();turns(page)[0].click();await until(()=>page.$('flag-build'),'the turn');
  const detail=page.text('turn-detail');for(const part of ['What Jev favored','Legal moves, in fixed order','Questions and answers','Requests to Jev','jev-1.13.0','Not finished','Search margin'])assert.ok(detail.includes(part),part);clean(detail);
  assert.equal(page.$('turn-detail').querySelectorAll('svg').length,2);assert.equal(page.$('turn-detail').querySelectorAll('.replay-mark').length,1,'the line just drawn is marked');
  page.$('flag-build').click();await until(()=>/Choose a legal move/.test(page.text('flag-status')),'the prompt');assert.equal(page.$('flag-download'),null);
  page.$('flag-move').value=page.$('flag-move').options[1].getAttribute('value');page.$('flag-reason').value='It keeps the long chain closed. Ask me@example.com';page.$('flag-build').click();await until(()=>page.$('flag-download'),'the review');
  assert.equal(saved,null,'the file is shown before it can be saved');assert.match(page.text('flag-review'),/Check the file/);assert.match(page.text('flag-review'),/replaced with \[removed\]/);
  page.$('flag-download').click();const file=JSON.parse(await saved.text());assert.equal(file.label,'Jagged');assert.equal(file.decision.chosenBy,'jev');assert.ok(file.report.expectedMove.id);assert.ok(!JSON.stringify(file).includes('me@'));assert.match(page.text('flag-status'),/The file was not sent anywhere/);
  assert.equal(v.posts(),posts,'no request carries the flag or the reason');assert.ok(!v.log.some(e=>(e.path+e.body).includes('long chain')));
  await tab(page,'log',()=>page.$('log-panel').querySelectorAll('td').some(c=>c.textContent==='Flagged'));turns(page)[0].click();await until(()=>page.$('flag-reason')?.value.includes('long chain'),'the saved flag');
  page.$('turn-detail').querySelectorAll('button').find(b=>b.textContent==='Open in replay').click();await until(()=>!page.$('replay-panel').hidden&&/^\d+ \/ \d+$/.test(page.text('replay-position')),'the replay');assert.equal(page.text('replay-position').split(' ')[0],/Turn (\d+)/.exec(detail)[1],'the replay opens at the same line');
});
test('browser practice keeps a local log, says Jev was not asked, and offers no report',async t=>{
  const v=await visitor(t);v.fail=()=>true;const page=await v.open();await playable(page);await draw(page);page.$('view-tab-reports').click();await until(()=>/only this browser practice match can be inspected/.test(page.text('record-panel')),'the explanation');
  await tab(page,'log',()=>turns(page).length>=1);assert.match(page.text('log-panel'),/browser practice against local code/);turns(page)[0].click();await until(()=>/cannot be reported as a Jev decision/.test(page.text('turn-detail')),'the explanation');assert.equal(page.$('flag-build'),null);clean(page.text('turn-detail'));
  page.$('report-tab-overview').click();await until(()=>/\d+ \/ 40/.test(page.text('metric-moves')),'analytics');page.$('report-tab-candidates').click();await until(()=>page.$('candidate-rows').children.length>1,'candidates');page.$('report-tab-timeline').click();await until(()=>page.$('timeline').children.length>3,'the timeline');
});
test('opening an older match in Reports leaves the running one on the board',async t=>{
  const v=await visitor(t),page=await v.open();await playable(page);await draw(page);await draw(page);const moves=drawn(page);page.$('new-game').click();page.$('confirm-new').click();await until(()=>drawn(page)<=1&&lines(page).length&&!page.$('new-game').disabled,'the second match');
  const live=board(page),started=drawn(page);await reports(page);await tab(page,'matches',()=>page.$('matches-panel').querySelectorAll('[data-open-match]').length===2);assert.ok(button(page,'matches-panel','Resume'));clean(page.text('matches-panel'));
  page.$('matches-panel').querySelectorAll('[data-open-match]')[1].click();await until(()=>/Match from/.test(page.text('subject-text'))&&turns(page).length>=2,'the older log');
  await tab(page,'replay',()=>page.text('replay-position')===`0 / ${moves}`);page.$('replay-next').click();assert.equal(page.text('replay-position'),`1 / ${moves}`);assert.equal(board(page),live,'the replay has its own board');assert.match(page.text('event-count'),/^\d\d+$/);
  await tab(page,'overview',()=>page.text('metric-moves')===`${moves} / 40`);page.$('audit').click();await until(()=>/^Valid:/.test(page.text('audit-result')),'the audit');
  page.$('subject-live').click();await until(()=>/The match in Play/.test(page.text('subject-text'))&&page.text('metric-moves')===`${started} / 40`,'the live match');assert.equal(page.text('audit-result'),'');
  page.$('view-tab-play').click();await draw(page);assert.equal(await v.count("status='active'"),1);
});
test('server scope without a Discord launch explains itself, and a failed load can be retried',async t=>{
  const v=await visitor(t),page=await v.open();await playable(page);await reports(page);const scope=name=>page.$('report-filters').querySelectorAll('[data-scope-filter]').find(b=>b.textContent===name).click();
  scope('This server');assert.match(page.text('record-panel'),/from its Discord command/);v.fail=path=>path.includes('/api/reports');scope('World');await until(()=>/could not load/.test(page.text('record-panel')),'the error');
  v.fail=null;button(page,'record-panel','Try again').click();await until(()=>/No verified ranked matches here yet/.test(page.text('record-panel')),'the empty state');
  await tab(page,'players',()=>/No player has a verified ranked match/.test(page.text('players-panel')));await tab(page,'leaderboard',()=>/No verified ranked results/.test(page.text('leaderboard-status')));assert.equal(page.$('report-filters').hidden,true);
});
test('finished matches draw a labeled chart and open a player breakdown without exposing IDs',async t=>{
  const id='223344556677889900',v=await visitor(t,{DISCORD_CLIENT_ID:'123456789012345678',DISCORD_CLIENT_SECRET:'fixture'});await v.client.user(id,'<b>Player</b>');
  for(let i=0;i<2;i++){const {body:m}=await v.client.create({mode:'jev',ranked:true});await v.client.step(m,'resign');}
  const page=await v.open();await playable(page);await reports(page);const chart=await until(()=>page.$('record-panel').querySelector('.rp-chart'),'the chart');
  assert.ok(chart.querySelectorAll('rect').length>=1);assert.match(chart.getAttribute('aria-label'),/same figures are in the table/);assert.match(page.text('record-panel'),/of 2 finished/);assert.match(page.text('record-panel'),/95% interval/);clean(page.text('record-panel'));
  await tab(page,'players',()=>/<b>Player<\/b> \(you\)/.test(page.text('players-panel')));assert.equal(page.$('players-panel').querySelector('b'),null,'a name is text, never markup');
  button(page,'players-panel','Show').click();assert.match(page.text('players-panel'),/2 verified ranked matches\./);assert.match(page.text('players-panel'),/Latest matches/);assert.ok(!page.text('players-panel').includes(id));assert.ok(!v.log.some(e=>e.path.includes(id)));
});
test('rows from one scope never stay under another, whether the next one is refused or the first one answers late',async t=>{
  const id='223344556677889900',v=await visitor(t,{DISCORD_CLIENT_ID:'123456789012345678',DISCORD_CLIENT_SECRET:'fixture'});await v.client.user(id,'Seen Player');const {body:m}=await v.client.create({mode:'jev',ranked:true});await v.client.step(m,'resign');
  await v.env.DB.prepare("UPDATE matches SET guild_id='711100411',channel_id='822200522'").run();await v.env.DB.prepare('UPDATE sessions SET context_json=?').bind(JSON.stringify({guildId:'711100411',channelId:'822200522',expiresAt:Date.now()+600000})).run();
  const expire=()=>v.env.DB.prepare("UPDATE sessions SET context_json=json_set(context_json,'$.expiresAt',1)").run();let release=null;const serve=v.serve,page=await v.open({fetch:async(path,init)=>{const r=await serve(path,init);if(release===true&&path.includes('scope=server'))await new Promise(done=>{release=done;});return r;}});await until(()=>!page.$('new-game').disabled,'the page');
  await reports(page);await tab(page,'players',()=>/Seen Player/.test(page.text('players-panel')));const chip=name=>page.$('report-filters').querySelectorAll('[data-scope-filter]').find(b=>b.textContent===name).click(),scope=name=>page.document.querySelectorAll('[data-scope]').find(b=>b.dataset.scope===name).click();
  chip('This server');await until(()=>/Seen Player/.test(page.text('players-panel')),'the server');await expire();chip('This channel');assert.doesNotMatch(page.text('players-panel'),/Seen Player/);await until(()=>/could not load/.test(page.text('players-panel')),'the refusal');assert.doesNotMatch(page.text('players-panel'),/Seen Player/);
  await v.env.DB.prepare("UPDATE sessions SET context_json=json_set(context_json,'$.expiresAt',?)").bind(Date.now()+600000).run();page.$('leaderboard-difficulty').value='easy';await tab(page,'leaderboard',()=>/Seen Player/.test(page.text('leaderboard-rows')));
  release=true;scope('server');assert.doesNotMatch(page.text('leaderboard-rows'),/Seen Player/);await until(()=>typeof release==='function','the held answer');await expire();scope('channel');await until(()=>/Launch from Discord/.test(page.text('leaderboard-status')),'the refusal');release();await new Promise(r=>setTimeout(r,50));assert.doesNotMatch(page.text('leaderboard-rows'),/Seen Player/);
});
test('leaving a scope empties Record, Players and Matches at once, hidden ones too, and drops late answers',async t=>{
  const v=await visitor(t,{DISCORD_CLIENT_ID:'123456789012345678',DISCORD_CLIENT_SECRET:'fixture'}),where={guildId:'711100411',channelId:'822200522'};await v.client.user('223344556677889900','Teammate');const {body:m}=await v.client.create({mode:'jev',ranked:true});await v.client.step(m,'resign');
  await v.env.DB.prepare('UPDATE matches SET guild_id=?,channel_id=?').bind(where.guildId,where.channelId).run();await v.client.user('998877665544332211','Viewer');await v.env.DB.prepare('UPDATE sessions SET context_json=?').bind(JSON.stringify({...where,expiresAt:Date.now()+600000})).run();
  let hold=null,release=null;const page=await v.open({fetch:async(path,init)=>{const r=await v.serve(path,init);if(hold?.(path))await new Promise(done=>{release=done;});return r;}});await until(()=>!page.$('new-game').disabled,'the page');
  const names = ['record', 'players', 'matches'], empty = (...tabs) => { for (const name of tabs) assert.equal(page.$(`${name}-panel`).textContent, '', `${name} still holds something`); }, off = name => names.filter(n => n !== name);
  const chip = name => page.$('report-filters').querySelectorAll('[data-scope-filter]').find(b => b.textContent === name).click(), expire = at => v.env.DB.prepare("UPDATE sessions SET context_json=json_set(context_json,'$.expiresAt',?)").bind(at).run();
  const fillServer = async () => { page.$('report-tab-record').click(); chip('This server'); await until(() => /1 finished/.test(page.text('record-panel')), 'the server record'); await tab(page, 'matches', () => /Teammate/.test(page.text('matches-panel'))); await tab(page, 'players', () => /Teammate/.test(page.text('players-panel'))); };
  page.$('view-tab-reports').click(); await until(() => page.$('report-filters').children.length, 'the filters'); await fillServer(); empty(...off('players'));
  // The grant expires and the server refuses the next scope.
  await expire(1); chip('This channel'); assert.doesNotMatch(page.text('players-panel'), /Teammate/, 'cleared before the answer'); empty(...off('players')); await until(() => /could not load/.test(page.text('players-panel')), 'the refusal'); assert.doesNotMatch(page.text('players-panel'), /Teammate/); empty(...off('players'));
  // The page itself knows the grant is gone.
  await expire(Date.now() + 600000); await fillServer(); const now = Date.now; Date.now = () => now() + 3600000; try { chip('This channel'); } finally { Date.now = now; } assert.match(page.text('players-panel'), /from its Discord command/); empty(...off('players'));
  // An answer for the old scope arrives after the scope changed, and another after the player opened a different tab.
  hold = url => url.includes('/reports/players') && url.includes('scope=server'); chip('This server'); await until(() => release, 'the held answer'); hold = null; chip('World'); await until(() => /Teammate/.test(page.text('players-panel')), 'the world'); const world = page.text('players-panel'); release(); await new Promise(r => setTimeout(r, 40)); assert.equal(page.text('players-panel'), world);
  release = null; hold = url => url.includes('/reports/matches?') && url.includes('scope=server'); chip('This server'); await until(() => /Teammate/.test(page.text('players-panel')), 'the server'); page.$('report-tab-matches').click(); await until(() => release, 'the held answer'); hold = null; page.$('report-tab-leaderboard').click(); release(); await new Promise(r => setTimeout(r, 40)); empty(...names);
});
