/** Reports API and model: scoped access, honest numbers, the per-turn Jev log and the evidence allowlist. Fixtures only; no provider is contacted. */
import test from 'node:test';import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {environment,Client,mockProvider} from './helpers.mjs';
import {getLegalActions} from '../public/games/box-score/rules.js';
import {flagEvidence} from '../public/report-core.js';
import {buildEvidence,compactTurn,groupTurns,turnDetail} from '../public/report-model.js';
const A='223344556677889900',B='998877665544332211';
const setup=(t,extra)=>{const env=environment(extra);t.after(()=>env.DB.close());return env;};
const get=async(c,path)=>{const r=await c.request('/api/reports/'+path);assert.equal(r.status,200,JSON.stringify(r.body));return r.body;};
async function play(c,{moves=Infinity,...options}={}){
  let {body:m,status}=await c.create(options);assert.equal(status,201,JSON.stringify(m));
  for(let i=0;i<moves&&m.status==='active';i++){const human=m.state.toMove===0,r=await c.step(m,human?'human_move':'jev_advance',human?getLegalActions(m.state)[0].edgeId:undefined);assert.equal(r.status,200,JSON.stringify(r.body));m=r.body;}
  return m;
}
const record=async(env,id)=>JSON.parse(await env.DB.prepare('SELECT record_json FROM matches WHERE id=?').bind(id).first('record_json'));
const launchFrom=(env,guildId,channelId)=>env.DB.prepare('UPDATE sessions SET context_json=?').bind(JSON.stringify({guildId,channelId,expiresAt:Date.now()+600000})).run();
const place=(env,id,guildId,channelId)=>env.DB.prepare('UPDATE matches SET guild_id=?,channel_id=? WHERE id=?').bind(guildId,channelId,id).run();

test('my record counts only the caller’s matches, with denominators, and an empty history is an honest zero',async t=>{
  const env=setup(t),c=new Client(env);await c.init();const empty=await get(c,'overview');assert.equal(empty.sample.matches,0);assert.equal(empty.kpis[1].value,null);assert.equal(empty.decisions.turns,0);
  const done=await play(c),open=await play(c,{moves:2,difficulty:'normal'});assert.equal(done.status,'completed');assert.equal(open.status,'active');
  const r=await get(c,'overview');assert.equal(r.sample.matches,2);assert.equal(r.outcomes.decided,1);assert.equal(r.outcomes.unfinished,1);assert.equal(r.kpis[1].value.n,1);assert.equal(r.outcomes[{win:'wins',loss:'losses',draw:'draws'}[done.outcome]],1);
  assert.deepEqual(r.sections[0].rows.map(x=>x.group),['easy','normal']);assert.equal((await get(c,'overview?difficulty=normal')).sample.matches,1);assert.equal((await get(c,'overview?opponent=jev')).sample.matches,0);assert.equal((await get(c,'matches?outcome=unfinished')).rows[0].id,open.id);
  const other=new Client(env);await other.init();assert.equal((await get(other,'overview')).sample.matches,0);
});
test('community scopes hold verified ranked results only, name players and never identify their matches',async t=>{
  const env=setup(t),a=new Client(env),b=new Client(env);await a.user(A,'Player A');const first=await play(a,{mode:'jev',ranked:true});await play(a,{mode:'jev'});await place(env,first.id,'711100411','822200522');
  await b.user(B,'Player B');const second=await play(b,{mode:'jev',ranked:true});await place(env,second.id,'711100411','777123456');await launchFrom(env,'711100411','777123456');
  const world=await get(b,'players?scope=world');assert.equal(world.total,2);assert.equal(world.rows.find(r=>r.name==='Player B').you,true);assert.equal(world.rows.find(r=>r.name==='Player A').you,false);
  const rows=(await get(b,'matches?scope=world&ranked=unranked&opponent=local')).rows;assert.equal(rows.length,2,'filters cannot widen or change a community scope');assert.equal(rows.find(r=>r.name==='Player A').id,undefined);assert.equal(rows.find(r=>r.name==='Player B').id,second.id);
  assert.equal((await get(b,'players?scope=server')).total,2);assert.deepEqual((await get(b,'players?scope=channel')).rows.map(r=>r.name),['Player B']);assert.equal((await get(b,'overview?scope=channel')).sample.matches,1);
  for(const view of ['overview','players','matches']){const text=JSON.stringify(await get(b,view+'?scope=world'));for(const secret of [A,B,first.id,'711100411','822200522','777123456','guild','user_id','owner_key','record_json'])assert.ok(!text.includes(secret),`${view} leaks ${secret}`);}
  for(const path of ['turns','turns/5','turns/5/evidence']){const r=await b.request(`/api/reports/matches/${first.id}/${path}`),missing=await b.request(`/api/reports/matches/${crypto.randomUUID()}/${path}`);assert.equal(r.status,404);assert.deepEqual(r.body,missing.body,'a private match looks exactly like one that does not exist');}
});
test('server and channel need a live launch context, a session is required, and bad filters are refused',async t=>{
  const env=setup(t),c=new Client(env);assert.equal((await c.request('/api/reports/overview')).status,401);await c.init();
  for(const scope of ['server','channel']){const r=await c.request('/api/reports/overview?scope='+scope);assert.equal(r.status,403);assert.equal(r.body.error,'community_context_required');}
  await c.user(A,'Player A');await launchFrom(env,'711100411','822200522');assert.equal((await c.request('/api/reports/overview?scope=server')).status,200);
  await env.DB.prepare("UPDATE sessions SET context_json=json_set(context_json,'$.expiresAt',1)").run();assert.equal((await c.request('/api/reports/overview?scope=server')).body.error,'community_context_expired');
  for(const q of ['scope=guild','difficulty=toString','period=1d','offset=-1','model=a%27b','sort=score','outcome=lost'])assert.equal((await c.request('/api/reports/matches?'+q)).status,400,q);assert.equal((await c.request('/api/reports/players')).status,400);
});
test('a Jev turn shows the position, ordered lines, the question, probabilities, proposal and timing, and matches the scoped figures',async t=>{
  const env=setup(t),c=new Client(env);await c.init();const m=await play(c,{mode:'jev',difficulty:'normal'}),{turns}=await get(c,`matches/${m.id}/turns`),jev=turns.filter(x=>x.source==='jev');assert.ok(jev.length>5);
  const {turn}=await get(c,`matches/${m.id}/turns/${jev[2].key}`);assert.equal(turn.attribution.jev,true);assert.equal(turn.position.edges.filter(x=>x!==null).length,turn.turn-1);assert.equal(turn.afterPosition.edges[turn.actualMove.id],1);
  assert.deepEqual(turn.candidates.map(x=>Number(x.id)),turn.candidates.map(x=>Number(x.id)).sort((a,b)=>a-b));assert.equal(turn.candidates.filter(x=>x.chosen).length,1);assert.equal(turn.candidates.filter(x=>x.proposed).length,1);assert.equal(turn.candidates[0].probability,1);
  assert.equal(turn.questions[0].criteria.length,turn.candidates.length);assert.equal(turn.questions[0].answer.confidence,1);assert.equal(turn.attemptLog[0].httpStatus,200);assert.equal(turn.attemptLog[0].inputTokens,120);assert.deepEqual(turn.missing,[]);assert.equal(turn.override.applied,false);assert.equal(turn.model,'jev-1.13.0');
  const r=await get(c,'overview'),bands=r.decisions.sections.find(s=>s.id==='by-confidence').rows,avg=list=>list.reduce((a,b)=>a+b,0)/list.length;assert.equal(bands.reduce((n,x)=>n+x.decisions,0),jev.length);assert.ok(Math.abs(bands.at(-1).gap-avg(jev.map(x=>x.gap)))<1e-9);
  assert.equal(turns.at(-1).key,(await get(c,`matches/${m.id}/turns?after=${turns.at(-2).key}`)).turns[0].key);assert.equal((await c.request(`/api/reports/matches/${m.id}/turns/1`)).status,404);
});
test('lines withheld by exact search are marked as not shown to Jev, and solved turns are not Jev’s',async t=>{
  const env=setup(t),c=new Client(env);await c.init();const m=await play(c,{mode:'jev',difficulty:'jev'}),full=await record(env,m.id),turns=groupTurns(full.events,full),rows=turns.map(compactTurn);
  const solved=rows.filter(x=>x.source==='solver');for(const x of solved){assert.equal(x.flaggable,false);assert.equal(x.proposal,null);}
  const narrowed=turns.find(x=>{const p=x.events.find(e=>e.type==='decision_prepared').data;return compactTurn(x).source==='jev'&&p.admissibleIds.length<p.candidates.length;});
  assert.ok(solved.length||narrowed,'the fixture reaches a solved endgame');if(narrowed){const d=turnDetail(narrowed,full);assert.ok(d.candidates.some(x=>!x.offered));assert.match(d.proposalMove.basis,/offered Jev only/);assert.equal(buildEvidence(narrowed,full).legalCandidates.some(x=>!x.offeredToJev),true);}
});
test('a failed provider is shown as a local fallback with its errors, never as a bad Jev move',async t=>{
  let calls=0;const env=setup(t,{FETCH:async()=>{calls++;return new Response('secret-provider-text',{status:500});}}),c=new Client(env);await c.init();const m=await play(c,{moves:2,mode:'jev'}),{turns:[x]}=await get(c,`matches/${m.id}/turns`);
  assert.equal(calls,2);assert.equal(x.source,'fallback');assert.equal(x.attempts,2);assert.deepEqual(x.errors,['http_500','http_500']);assert.equal(x.flaggable,false);
  const {turn}=await get(c,`matches/${m.id}/turns/${x.key}`);assert.equal(turn.attribution.jev,false);assert.match(turn.attribution.text,/not a Jev decision/);assert.equal(turn.retries,1);assert.ok(!JSON.stringify(turn).includes('secret-provider-text'));
  const refused=await c.request(`/api/reports/matches/${m.id}/turns/${x.key}/evidence`);assert.equal(refused.status,422);assert.equal(refused.body.error,'not_a_jev_decision');
  const errors=(await get(c,'overview')).decisions.sections.find(s=>s.id==='errors');assert.deepEqual(errors.rows[0],{group:'HTTP 500 from Jev',n:2,share:{k:2,n:2}});assert.equal((await get(c,'matches')).rows[0].opponentName,'Jev, then local practice');
});
test('evidence is an allowlist: planted secrets and Discord details never leave',async t=>{
  const env=setup(t),c=new Client(env);await c.user(A,'Player A');const m=await play(c,{mode:'jev',ranked:true,difficulty:'normal'});await place(env,m.id,'711100411999','822200522999');
  const planted={userId:A,displayName:'PLANTED-NAME',guild_id:'711100411999',sessionToken:'PLANTED-SESSION',authorization:'Bearer PLANTED-BEARER',raw:{provider:'PLANTED-DUMP'}},infect=v=>Array.isArray(v)?v.map(infect):v&&typeof v==='object'?{...Object.fromEntries(Object.entries(v).map(([k,x])=>[k,infect(x)])),...planted}:v;
  const full=await record(env,m.id);full.events=full.events.map(e=>{const x={...infect(e),type:e.type};
    if(e.type==='decision_prepared')x.data.request.questions.move.instructions+=` Ask <@${A}> at planted@example.com or https://discord.com/channels/711100411999/822200522999 with Bearer PLANTED-BEARER`;
    if(e.type==='provider_attempt')x.data.errorCode='PLANTED ERROR';return x;});
  full.profile={...full.profile,...planted,prompt:'sk-PLANTED-KEY-1234567890'};Object.assign(full,planted);await env.DB.prepare('UPDATE matches SET record_json=? WHERE id=?').bind(JSON.stringify(full),m.id).run();
  const row=(await get(c,`matches/${m.id}/turns`)).turns.find(x=>x.source==='jev'),{evidence}=await get(c,`matches/${m.id}/turns/${row.key}/evidence`),{turn}=await get(c,`matches/${m.id}/turns/${row.key}`);
  for(const [name,text] of [['evidence',JSON.stringify(evidence)],['turn log',JSON.stringify(turn)]])for(const secret of ['PLANTED','planted@',A,'Player A','711100411999','822200522999','discord.com','session','csrf','monotonicMs','domainId','requestId','previousHash'])assert.ok(!text.includes(secret),`${name} leaks ${secret}`);
  for(const secret of [m.id,m.poolId,'poolId','matchId','decisionId'])assert.ok(!JSON.stringify(evidence).includes(secret),`evidence leaks ${secret}`);
  assert.equal(evidence.label,'Jagged');assert.equal(evidence.audience,'TypeSafe');assert.equal(evidence.report,null);assert.match(evidence.questions[0].instructions,/\[removed\]/);assert.equal(evidence.position.edges.length,40);assert.match(evidence.evidenceId,/^[a-f0-9]{16}$/);
  assert.deepEqual(Object.keys(evidence),['format','label','audience','game','decision','position','legalCandidates','questions','result','timing','outcome','missing','privacy','reasoning','report','evidenceId']);
});
test('a flag needs a different legal line and a reason',async t=>{
  const env=setup(t),c=new Client(env);await c.init();const m=await play(c,{moves:3,mode:'jev'}),row=(await get(c,`matches/${m.id}/turns`)).turns.find(x=>x.source==='jev'),{evidence}=await get(c,`matches/${m.id}/turns/${row.key}/evidence`),other=evidence.legalCandidates.find(x=>x.id!==evidence.result.actualMove.id);
  const done=flagEvidence(evidence,{expected:other.id,reason:'It does not set up a box. Mail me@example.com'});assert.equal(done.report.label,'Jagged');assert.equal(done.report.expectedMove.id,other.id);assert.ok(!done.report.reason.includes('me@'));
  assert.throws(()=>flagEvidence(evidence,{expected:evidence.result.actualMove.id,reason:'long enough reason'}),/other than/);assert.throws(()=>flagEvidence(evidence,{expected:'99',reason:'long enough reason'}),/legal move/);
});
test('older and practice journals stay readable: missing fields are named, not guessed',async t=>{
  const lines=(await readFile(new URL('../reports/sample-export/journal.jsonl',import.meta.url),'utf8')).trim().split('\n').map(JSON.parse),turns=groupTurns(lines,{difficulty:'normal'}),rows=turns.map(compactTurn);assert.ok(rows.length>10);assert.ok(rows.every(x=>!x.flaggable&&x.source!=='jev'));
  const practice=structuredClone(turns[0]);for(const e of practice.events)if(e.type==='decision_prepared'){delete e.data.request;delete e.data.admissibleIds;delete e.data.requestHash;}assert.deepEqual(turnDetail(practice,{}).missing,[],'local practice never had a question to record');
  const env=setup(t),c=new Client(env);await c.init();const m=await play(c,{moves:2,mode:'jev'}),full=await record(env,m.id),[old]=groupTurns(full.events,full);
  for(const e of old.events){if(e.type==='decision_prepared')delete e.data.request;if(e.type==='decision_completed'){delete e.data.response;delete e.data.probabilities;delete e.data.confidence;}}old.events=old.events.filter(e=>e.type!=='provider_attempt');
  const d=turnDetail(old,{});assert.equal(d.proposalMove,null);assert.equal(d.override,null);assert.equal(d.model,'jev-1.13.0');for(const name of ['The question Jev was asked','Jev’s confidence','Jev’s probabilities','Jev’s own choice','Token usage'])assert.ok(d.missing.includes(name),name);assert.deepEqual(buildEvidence(old,full).questions,[]);
});
test('reading reports changes no match, sends nothing to Jev, and logs routes without IDs',async t=>{
  let calls=0;const env=setup(t,{FETCH:(...a)=>{calls++;return mockProvider(...a);}}),c=new Client(env);await c.init();const m=await play(c,{moves:4,mode:'jev'}),before=JSON.stringify(await record(env,m.id)),asked=calls,row=(await get(c,`matches/${m.id}/turns`)).turns[0];
  await get(c,'overview');await get(c,'matches');await get(c,`matches/${m.id}/turns/${row.key}`);await c.request(`/api/reports/matches/${m.id}/turns/${row.key}/evidence`);assert.equal(calls,asked);assert.equal(JSON.stringify(await record(env,m.id)),before);
  const logged=(await env.DB.prepare("SELECT data_json FROM operational_events WHERE type='http_request'").all()).results.map(r=>JSON.parse(r.data_json).route);assert.ok(logged.includes('/api/reports/matches/:match/turns/:turn/evidence'));assert.ok(!logged.some(r=>r.includes(m.id)||r==='/api/unknown'));
});
test('no public response holds another player’s ID, plain or encoded, and leaderboard pages still join up',async t=>{
  const env=setup(t),ids=[];for(let i=0;i<27;i++){const c=new Client(env),id=String(700100200300400500n+BigInt(i));await c.user(id,'Player '+i);const {body:m}=await c.create({mode:'jev',ranked:true});await c.step(m,'resign');await place(env,m.id,'711100411','822200522');ids.push(id,m.id);}
  const viewer=new Client(env);await viewer.user(B,'Player B');const {body:own}=await viewer.create({mode:'jev',ranked:true});await viewer.step(own,'resign');await launchFrom(env,'711100411','822200522');
  const sessions=(await env.DB.prepare('SELECT token_hash FROM sessions').all()).results.map(s=>s.token_hash),seen=[],names=[];
  for(const scope of ['world','server','channel']){
    for(const view of ['overview','players','matches'])seen.push(await get(viewer,`${view}?scope=${scope}`));
    const first=await viewer.request(`/api/leaderboard?difficulty=easy&scope=${scope}`);assert.equal(first.body.rows.length,25);const cursor=first.body.nextCursor;assert.ok(cursor);assert.deepEqual(Object.keys(JSON.parse(atob(cursor))),['signature','offset']);
    const second=await viewer.request(`/api/leaderboard?difficulty=easy&scope=${scope}&cursor=${encodeURIComponent(cursor)}`);seen.push(first.body,second.body);names.push(new Set([...first.body.rows,...second.body.rows].map(r=>r.display_name)).size);
  }
  assert.deepEqual(names,[28,27,27],'every player once, none skipped or repeated');
  const strings=v=>typeof v==='string'?[v]:v&&typeof v==='object'?Object.values(v).flatMap(strings):[];
  for(const text of seen.flatMap(strings))for(const form of [text,Buffer.from(text,'base64').toString('latin1'),Buffer.from(text,'hex').toString('latin1')])for(const id of [...ids,...sessions,B,'711100411','822200522'])assert.ok(!form.includes(id),`a response holds ${id}`);
  assert.deepEqual([...new Set(seen.flatMap(s=>s.rows??[]).map(r=>r.id).filter(Boolean))],[own.id],'only the caller’s own match can be opened');
  for(const bad of [{signature:'x',offset:25},{offset:1},{signature:JSON.parse(atob((await viewer.request('/api/leaderboard?difficulty=easy')).body.nextCursor)).signature,offset:-1}])assert.equal((await viewer.request('/api/leaderboard?difficulty=easy&cursor='+encodeURIComponent(btoa(JSON.stringify(bad))))).status,400);
});
test('agreement treats exact ties and rounding noise as a match and small real gaps as a gap',async t=>{
  const env=setup(t),c=new Client(env);await c.init();const m=await play(c,{mode:'jev',difficulty:'normal'}),full=await record(env,m.id),long=2.9895833333333335,cases=[[long,long,true,0],[long,long+Number.EPSILON*2,true,0],[long,long+.5,false,.5],[.1+.2,.3,true,0],[-1/3,-1/3+1e-6,false,1e-6],[long,long-2,true,0]];let i=0;
  const jev=groupTurns(full.events,full).filter(x=>compactTurn(x).source==='jev').slice(0,cases.length);assert.equal(jev.length,cases.length);
  for(const turn of jev){const [played,other]=cases[i++],p=turn.events.find(e=>e.type==='decision_prepared').data;for(const x of p.candidates)x.search.estimate=x.edgeId===turn.commit.data.edgeId?played:other;}
  await env.DB.prepare('UPDATE matches SET record_json=? WHERE id=?').bind(JSON.stringify(full),m.id).run();const {turns}=await get(c,`matches/${m.id}/turns`),shown=jev.map(x=>turns.find(y=>y.key===x.key));
  assert.deepEqual(shown.map(x=>x.agree),cases.map(x=>x[2]));shown.forEach((x,n)=>assert.ok(Math.abs(x.gap-cases[n][3])<1e-9,`case ${n}`));
  const all=turns.filter(x=>x.source==='jev'),rows=(await get(c,'overview')).decisions.sections.find(s=>s.id==='by-confidence').rows;assert.equal(rows.at(-1).agree.k,all.filter(x=>x.agree).length);assert.equal(rows.at(-1).agree.n,all.length);
});
