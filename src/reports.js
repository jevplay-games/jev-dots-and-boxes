/** Reports API. Read-only: it adds no tables, no model calls and no stored data.
 *  Access, enforced here and not only in the page:
 *  - "mine" reads the caller's own matches, by the same owner key as every match endpoint.
 *  - "world", "server" and "channel" read verified ranked results only. Server and channel need the caller's own live
 *    Discord launch context, exactly like the leaderboard. Rows carry the public display name and totals, no IDs.
 *  - A turn log or evidence is served to the match owner only; anyone else gets the same 404 as for a missing match. */
import {all,fail,first,json,quota} from './common.js';
import {communityContext} from './leaderboard.js';
import {loadMatch} from './matches.js';
import {sha256} from '../public/analytics.js';
import {PROFILES} from '../public/games/box-score/analysis.js';
import {ReportError,REPORTS_VERSION,applyFilters,decisionSections,explore,overview,parseFilters,periodStart,players} from '../public/report-core.js';
import {SPEC,buildEvidence,compactTurn,groupTurns,turnDetail} from '../public/report-model.js';
// A stored match holds its whole journal (about 600 KB when complete), so these caps are lower than the row count suggests.
const MATCH_CAP=200,SAMPLE_MATCHES=20;
const FIELDS=`m.id,m.user_id,m.status,m.ranked,m.outcome,m.first_player,m.created_at,m.expires_at,json_extract(m.record_json,'$.difficulty') AS difficulty,json_extract(m.record_json,'$.mode') AS mode,json_extract(m.record_json,'$.profile.model') AS model,
  json_extract(m.record_json,'$.events[0].data.mode') AS created_mode,
  (SELECT SUM(value=0) FROM json_each(m.record_json,'$.state.boxes')) AS human_boxes,(SELECT SUM(value=1) FROM json_each(m.record_json,'$.state.boxes')) AS jev_boxes`;
const toRow=(m,own,name)=>{
  const jev=m.mode==='jev',ended=m.status!=='active'||m.expires_at<=Date.now(),human=m.human_boxes??0,opponent=m.jev_boxes??0;
  return {id:m.id,own,player:m.user_id??'you',name,at:m.created_at,difficulty:m.difficulty,model:m.created_mode==='local'?null:m.model,ranked:!!m.ranked,status:m.status==='active'&&ended?'expired':m.status,opponent:jev?'jev':'local',
    opponentName:jev?m.model:m.created_mode==='jev'?'Jev, then local practice':SPEC.localName,outcome:m.outcome??'unfinished',humanBoxes:human,jevBoxes:opponent,margin:human-opponent,
    starter:m.first_player===0?'You':'Opponent',ending:m.status==='completed'?'Played to the end':m.status==='forfeit'?'Conceded or timed out':m.status==='void'?'Voided':'Still open'};
};
async function ownRows(env,s,since){
  const {total}=await first(env,'SELECT COUNT(*) AS total FROM matches WHERE owner_key=? AND created_at>=?',s.ownerKey,since??0);
  const rows=await all(env,`SELECT ${FIELDS} FROM matches m WHERE m.owner_key=? AND m.created_at>=? ORDER BY m.created_at DESC,m.id LIMIT ?`,s.ownerKey,since??0,MATCH_CAP);
  return {total,rows:rows.map(m=>toRow(m,true))};
}
async function communityRows(env,scope,s,since){
  const context=scope==='world'?null:communityContext(s);let where="m.ranked=1 AND m.verified=1 AND m.status IN('completed','forfeit') AND m.created_at>=?";const args=[since??0];
  if(scope!=='world'){where+=' AND m.guild_id=?';args.push(context.guildId);}
  if(scope==='channel'){where+=' AND m.channel_id=?';args.push(context.channelId);}
  const {total}=await first(env,`SELECT COUNT(*) AS total FROM matches m WHERE ${where}`,...args);
  const rows=await all(env,`SELECT ${FIELDS},u.display_name FROM matches m JOIN users u ON u.discord_id=m.user_id WHERE ${where} ORDER BY m.created_at DESC,m.id LIMIT ?`,...args,MATCH_CAP);
  return {total,rows:rows.map(m=>({...toRow(m,m.user_id===s.user_id,m.display_name),starter:m.first_player===0?'Player':'Opponent'}))};
}
/** Compact turns for the newest matches. One journal is read at a time, and only totals leave this function. */
async function sampleDecisions(env,rows){
  const chosen=rows.slice().sort((a,b)=>b.at-a.at).slice(0,SAMPLE_MATCHES),turns=[];
  for(const r of chosen){const row=await first(env,'SELECT record_json FROM matches WHERE id=?',r.id);if(!row)continue;const m=JSON.parse(row.record_json);turns.push(...groupTurns(m.events,m).map(compactTurn));}
  return {turns,matches:chosen.length};
}
export async function report(request,env,s,view){
  let filters;
  try{filters=parseFilters(new URL(request.url).searchParams,{difficulties:Object.keys(PROFILES)});}catch(error){if(error instanceof ReportError)fail(400,'invalid_filter',error.message);throw error;}
  await quota(env,`reports:${s.token_hash}`,600);
  const since=periodStart(filters.period),{total,rows}=filters.scope==='mine'?await ownRows(env,s,since):await communityRows(env,filters.scope,s,since),kept=applyFilters(rows,filters);
  const base={version:REPORTS_VERSION,scope:filters.scope,filters,models:[...new Set(rows.map(r=>r.model).filter(Boolean))].sort(),sample:{matches:kept.length,read:rows.length,total,capped:total>rows.length}};
  if(view==='players'){if(filters.scope==='mine')fail(400,'invalid_filter','Choose World, Server or Channel to compare players.');return json({...base,...players(kept,SPEC,filters.offset)});}
  if(view==='matches')return json({...base,...explore(kept,filters,SPEC)});
  const sampled=await sampleDecisions(env,kept);
  return json({...base,...overview(kept,filters,SPEC),decisions:{matches:sampled.matches,of:kept.length,turns:sampled.turns.length,sections:decisionSections(sampled.turns,SPEC)}});
}
const header=m=>({id:m.id,status:m.status,ranked:m.ranked,verified:m.verified,mode:m.mode,createdAt:m.createdAt,rounds:m.state.ply,difficulty:m.difficulty,model:m.profile?.model??null});
/** The owner's Jev log: every turn, one turn in full, or sanitized evidence for a decision Jev made. */
export async function matchTurns(request,env,s,id,key,evidence){
  const {match:m}=await loadMatch(env,id,s);await quota(env,`report-turns:${s.token_hash}`,3000);const turns=groupTurns(m.events,m);
  if(key===null){
    const after=Number(new URL(request.url).searchParams.get('after')??0);if(!Number.isInteger(after)||after<0)fail(400,'invalid_turn_cursor');
    return json({match:header(m),turns:turns.filter(t=>t.key>after).map(compactTurn),nextAfter:null});
  }
  const turn=turns.find(t=>t.key===key);if(!turn)fail(404,'turn_not_found','That turn is not in this match.');
  if(!evidence)return json({match:header(m),turn:turnDetail(turn,m,{finalState:m})});
  const file=buildEvidence(turn,m);if(!file)fail(422,'not_a_jev_decision','Jev did not choose this move, so there is no Jev decision to report.');
  return json({evidence:{...file,evidenceId:(await sha256(file)).slice(0,16)}});
}
