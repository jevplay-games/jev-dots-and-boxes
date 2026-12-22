/** Box Score reports: turns recorded events into an inspectable Jev log, and one Jev decision into sanitized evidence.
 *  Pure functions over the event journal, used by the Worker (stored matches) and the page (browser practice).
 *  Older journals stay readable: a field that was not recorded is reported as missing, never guessed. */
import {applyAction,createInitialState,edgeLabel,geometry,getScore} from './games/box-score/rules.js';
import {PROFILES} from './games/box-score/analysis.js';
import {EVIDENCE_FORMAT,allow,bool,int,minute,num,safeCode,safeVersion,scrub} from './report-core.js';
export const SOURCES={
  jev:{label:'Jev',text:'Jev was given the legal lines and chose this one.'},
  solver:{label:'Solved by search',text:'The game had solved the position exactly and one line was best, so Jev was not asked. This is not a Jev decision.'},
  forced:{label:'Forced move',text:'Only one line was left. Jev was not asked, so this is not a Jev decision.'},
  local:{label:'Local practice',text:'Local practice code chose this line. Jev was not asked, so this is not a Jev decision.'},
  fallback:{label:'Local fallback',text:'Jev gave no usable answer, so local code played on and the match stopped counting. This is not a Jev decision.'}
};
export const SPEC={
  metrics:[{key:'humanBoxes',label:'Your boxes',format:'int',best:true},{key:'jevBoxes',label:'Opponent boxes',format:'int',best:true},{key:'margin',label:'Box margin',format:'signed'}],
  splits:[{key:'difficulty',title:'By difficulty',label:'Difficulty',order:Object.keys(PROFILES)},{key:'opponentName',title:'By opponent version',label:'Opponent'},
    {key:'starter',title:'By who started',label:'First line'},{key:'ending',title:'By how the match ended',label:'Ending',note:'A conceded match, or one left past its 24-hour limit, counts as a loss.'}],
  names:{},localName:'Local practice',bestKey:'humanBoxes',sources:SOURCES,
  agreeLabel:'Matched the best searched line',gapLabel:'Average boxes given up',
  qualityNote:'Boxes given up compares the line played with the best one in this game’s own search. It is exact only when the position was solved, and otherwise a hint, not proof of a mistake. Easy matches have no search, so they are not measured. Confidence is not the chance of winning.',
  phaseLabel:'Stage of the match',phases:['Opening (lines 1 to 13)','Middle (lines 14 to 26)','Endgame (lines 27 to 40)'],
  optionBand:n=>!n?null:n<10?'2 to 9 legal':n<20?'10 to 19 legal':'20 or more legal'
};
const phaseOf=ply=>ply<13?SPEC.phases[0]:ply<26?SPEC.phases[1]:SPEC.phases[2];
/** Splits a journal into the opponent's turns, replaying the rules so each turn has its exact position before the move. */
export function groupTurns(events,manifest,before=null){
  const turns=[];let state=before,current=[];
  for(const e of events){
    if(e.type==='match_created'){state=createInitialState({size:manifest?.state?.size??4,firstPlayer:e.data.firstPlayer===1?1:0});continue;}
    if(e.type!=='move_committed'){current.push(e);continue;}
    let after=null;try{after=state&&applyAction(state,{edgeId:e.data.edgeId}).state;}catch{}
    if(e.data.player===1)turns.push({key:e.sequence,events:[...current,e],before:state,after,commit:e});
    state=after;current=[];
  }
  // A decision that is still pending, or was lost, has been prepared but has no line.
  if(current.some(e=>e.type==='decision_prepared'))turns.push({key:current.at(-1).sequence,events:current,before:state,after:null,commit:null});
  return turns;
}
const last=(turn,type)=>turn.events.findLast(e=>e.type===type)?.data??null;
const decisionOf=turn=>last(turn,'decision_completed')??{};
const preparedOf=turn=>{const id=decisionOf(turn).decisionId;return turn.events.findLast(e=>e.type==='decision_prepared'&&(!id||e.data.decisionId===id))?.data??{};};
function attemptsOf(turn){
  const list=[];
  for(const e of turn.events){
    if(e.type==='provider_attempt')list.push({attempt:list.length+1,at:e.utc??null,httpStatus:int(e.data.status),latencyMs:num(e.data.latencyMs),errorCode:e.data.ok?null:safeCode(e.data.errorCode)??'unrecognized',inputTokens:int(e.data.usage?.input_tokens),outputTokens:int(e.data.usage?.output_tokens)});
    if(e.type==='decision_lease_expired')list.push({attempt:list.length+1,at:e.utc??null,httpStatus:null,latencyMs:null,errorCode:'lease_expired',inputTokens:null,outputTokens:null});
  }
  return list;
}
const choiceOf=d=>{const c=d.source==='jev'?d.response?.answers?.move?.choice:null;return typeof c==='string'&&/^\d{1,3}$/.test(c)?Number(c):null;};
function qualityOf(d,candidates){
  const known=candidates.filter(c=>Number.isFinite(c.search?.estimate)),chosen=known.find(c=>c.edgeId===d.edgeId);
  if(candidates.length<2||known.length!==candidates.length||!chosen)return {agree:null,gap:null,best:null,exact:null};
  const best=known.reduce((a,b)=>b.search.estimate>a.search.estimate?b:a),raw=Math.max(0,best.search.estimate-chosen.search.estimate),gap=raw<=1e-9?0:raw; // rounding noise is a tie
  return {agree:gap===0,gap,best,exact:known.every(c=>c.search.exact===true)};
}
export function compactTurn(turn){
  const d=decisionOf(turn),size=turn.before?.size??4,list=preparedOf(turn).candidates??[],attempts=attemptsOf(turn),choice=choiceOf(d),q=qualityOf(d,list),ply=turn.before?.ply??null;
  const base={key:turn.key,turn:turn.commit?.data.ply??(ply??0)+1,at:turn.commit?.utc??turn.events.at(-1)?.utc??null,attempts:attempts.length,errors:attempts.map(a=>a.errorCode).filter(Boolean),phase:ply===null?null:phaseOf(ply)};
  if(!turn.commit)return {...base,status:'unresolved',source:null,move:null,proposal:null,confidence:null,options:list.length||null,gap:null,agree:null,latencyMs:null,providerMs:null,gain:null,flaggable:false};
  const source=turn.commit.data.source??d.source??null,edge=turn.commit.data.edgeId;
  return {...base,status:'committed',source,move:edgeLabel(size,edge),proposal:choice===null?null:edgeLabel(size,choice),overridden:choice!==null&&choice!==edge,confidence:num(d.confidence),options:list.length||int(d.candidateCount),gap:q.gap,agree:q.agree,
    latencyMs:num(d.totalMs),providerMs:source==='jev'?attempts.findLast(a=>!a.errorCode)?.latencyMs??null:null,gain:turn.commit.data.capturedBoxes?.length??null,flaggable:source==='jev'};
}
const candidateColumns=[{key:'probability',label:'Jev’s probability',format:'pct'},{key:'captures',label:'Boxes taken',format:'int'},{key:'thirdSides',label:'Boxes set up',format:'int'},{key:'risk',label:'Opponent can take',format:'int'},{key:'safe',label:'Safe lines left',format:'int'},{key:'estimate',label:'Search margin',format:'signed'},{key:'evidence',label:'Search result',format:'text'},{key:'nodes',label:'Positions searched',format:'int'}];
const boardOf=(state,mark=null)=>({kind:'boxes',size:state.size,edges:state.edges,boxes:state.boxes,mark,note:(s=>`You ${s.human}, opponent ${s.jev}, ${state.edges.length-state.ply} lines left`)(getScore(state))});
/** Everything recorded about one opponent turn, field by field. Never a raw event or an identifier. */
export function turnDetail(turn,manifest,context={}){
  const summary=compactTurn(turn),d=decisionOf(turn),p=preparedOf(turn),size=turn.before?.size??4,label=id=>Number.isInteger(id)&&geometry(size).edges[id]?edgeLabel(size,id):null;
  const list=(p.candidates??[]).slice().sort((a,b)=>a.edgeId-b.edgeId),askedJev=summary.source==='jev'||attemptsOf(turn).some(a=>a.errorCode!=='lease_expired'),choice=choiceOf(d),q=qualityOf(d,list),asked=p.request?.questions?.move,answer=d.response?.answers?.move,missing=[];
  const offered=Array.isArray(p.admissibleIds)?p.admissibleIds:null,probabilities=answer?.probabilities??d.probabilities??null,attempts=attemptsOf(turn),ok=attempts.findLast(a=>!a.errorCode);
  if(!turn.before)missing.push('The position before the move');
  if(!list.length)missing.push('The list of legal lines');
  if(askedJev&&!p.request)missing.push('The question Jev was asked');
  if(summary.source==='jev'){if(num(d.confidence)===null)missing.push('Jev’s confidence');if(!probabilities)missing.push('Jev’s probabilities');if(choice===null)missing.push('Jev’s own choice');if(summary.providerMs===null)missing.push('Jev’s answer time');if(num(ok?.inputTokens??null)===null)missing.push('Token usage');}
  if(!summary.at)missing.push('When the move was made');
  const m=context.finalState,result=m?.status==='completed'?{win:'You won the match',loss:'The opponent won the match',draw:'The match was a draw'}[m.outcome]:m?.status==='forfeit'?'The match was conceded or timed out':null,move=turn.commit?.data;
  return {...summary,game:'box-score',difficulty:Object.hasOwn(PROFILES,manifest?.difficulty)?manifest.difficulty:null,model:askedJev?safeVersion(p.request?.model??d.model??manifest?.profile?.model):null,
    versions:{Rules:safeVersion(manifest?.profile?.rules??manifest?.state?.rulesVersion),Search:safeVersion(manifest?.profile?.analysis),Prompt:safeVersion(manifest?.profile?.prompt)},
    attribution:summary.status==='unresolved'?{label:'No line was drawn',text:'This decision is still pending, or was lost before a line was drawn.',jev:false}:{label:SOURCES[summary.source]?.label??'Not recorded',text:SOURCES[summary.source]?.text??'The journal does not say who chose this line.',jev:summary.source==='jev'},
    position:turn.before?boardOf(turn.before):null,afterPosition:turn.after?boardOf(turn.after,move.edgeId):null,
    candidateColumns,candidates:list.map((c,i)=>({id:String(c.edgeId),order:i+1,label:label(c.edgeId)??'Not recorded',chosen:c.edgeId===move?.edgeId,proposed:c.edgeId===choice,offered:offered?offered.includes(c.edgeId):askedJev,probability:num(probabilities?.[String(c.edgeId)]),
      captures:int(c.capturesNow),thirdSides:int(c.newThirdSides),risk:int(c.opponentImmediateCapture),safe:int(c.safeMovesAfter),estimate:num(c.search?.estimate),evidence:c.search?c.search.exact===true?'Exact':'Estimate':'Not searched',nodes:int(c.search?.nodes)})),
    questions:asked&&askedJev?[{id:'move',candidate:null,label:'Which line to draw',type:'choice',instructions:scrub(asked.instructions,1000),criteria:Object.keys(asked.criteria??{}).filter(k=>label(Number(k))).sort((a,b)=>a-b).map(k=>({key:k,text:label(Number(k))})),
      answer:choice===null?null:{value:label(choice),scale:'One choice from the lines offered',confidence:num(answer.confidence??d.confidence),probabilities:Object.entries(probabilities??{}).filter(([k])=>label(Number(k))).map(([k,v])=>({key:k,p:num(v)}))}}]:[],
    proposalMove:choice===null?null:{id:String(choice),label:label(choice),basis:offered&&offered.length<list.length?`Jev’s own choice. The game had solved the position and offered Jev only the ${offered.length} equally good lines of ${list.length}.`:'Jev’s own choice from every legal line.'},
    actualMove:move?{id:String(move.edgeId),label:label(move.edgeId)}:null,
    override:choice===null?null:choice!==move.edgeId?{applied:true,text:'Jev gave two or more lines the same probability, and the game played the first of them.'}:{applied:false,text:'The line played is the one Jev chose.'},
    quality:q.best?{agree:q.agree,gap:q.gap,exact:q.exact,text:q.agree?`No other line had a better ${q.exact?'solved':'estimated'} result.`:`${q.exact?'The solved position':'The search estimate'} favored ${label(q.best.edgeId)} by ${num(q.gap).toLocaleString(undefined,{maximumFractionDigits:2})} boxes.${q.exact?'':' That is a hint, not proof of a mistake.'}`}:null,
    timing:[{label:'Whole decision',value:num(d.totalMs),format:'ms'},{label:'Jev’s answer',value:summary.providerMs,format:'ms'},{label:'Preparing the legal lines',value:num(d.featureMs??p.featureMs),format:'ms'}],
    attemptLog:attempts,retries:Math.max(0,attempts.length-1),
    outcome:[{label:'Boxes taken',value:summary.gain,format:'int'},{label:'Moves again',value:typeof move?.retainsMove==='boolean'?move.retainsMove?'Yes':'No':null,format:'text'},{label:'Your boxes after',value:num(move?.score?.human),format:'int'},{label:'Opponent boxes after',value:num(move?.score?.jev),format:'int'},{label:'Match result',value:result??'Not finished',format:'text'}],
    replay:summary.status==='committed'?summary.turn:null,missing};
}
const FEATURES={capturesNow:int,newThirdSides:int,nextPlayer:int,capturableAfter:int,opponentImmediateCapture:int,safeMovesAfter:int};
const SEARCH={estimate:num,exact:bool,requestedDepth:int,nodes:int,nodeBudget:int,cacheHits:int,cutoffs:int};
const component=c=>({type:['chain','loop','unclassified'].includes(c?.type)?c.type:null,length:int(c?.length),exteriorPorts:int(c?.exteriorPorts),boxes:Array.isArray(c?.boxes)?c.boxes.map(int).filter(x=>x!==null):[]});
const who=v=>v===0?'human':v===1?'jev':null;
/** Evidence for one Jev decision, built up from an allowlist. It holds the board Jev was shown and what it answered, and
 *  nothing about the player: no match, account or Discord ID, no name, no session, no raw provider reply. */
export function buildEvidence(turn,manifest){
  const d=decisionOf(turn);
  if(!turn.commit||turn.commit.data.source!=='jev'||d.source!=='jev')return null;
  const t=turnDetail(turn,manifest),p=preparedOf(turn),state=turn.before,list=(p.candidates??[]).slice().sort((a,b)=>a.edgeId-b.edgeId);
  return {format:EVIDENCE_FORMAT,label:'Jagged',audience:'TypeSafe',game:{name:'Box Score',rules:'Dots and Boxes',rulesVersion:t.versions.Rules},
    decision:{turn:t.turn,decidedAt:minute(t.at),chosenBy:'jev',difficulty:t.difficulty,model:t.model,searchVersion:t.versions.Search,promptVersion:t.versions.Prompt,objective:'Maximize the acting player’s final box count.'},
    position:state&&{boardSize:state.size,actingPlayer:'jev',score:getScore(state),edges:geometry(state.size).edges.map(e=>({id:String(e.id),label:edgeLabel(state.size,e.id),drawnBy:who(state.edges[e.id])})),boxes:state.boxes.map(who),layout:'Dots are lettered left to right and numbered top to bottom. Boxes are listed row by row from the top left.'},
    legalCandidates:t.candidates.map((c,i)=>({order:c.order,id:c.id,label:c.label,offeredToJev:c.offered,probability:c.probability,features:allow(list[i],FEATURES),componentsAfter:Array.isArray(list[i].componentsAfter)?list[i].componentsAfter.map(component):null,search:list[i].search?allow(list[i].search,SEARCH):null})),
    questions:t.questions.map(q=>({id:q.id,type:q.type,instructions:q.instructions,options:q.criteria.map(c=>c.key),answer:q.answer&&{choice:t.proposalMove.id,confidence:q.answer.confidence,probabilities:Object.fromEntries(q.answer.probabilities.map(x=>[x.key,x.p]))}})),
    result:{jevProposal:t.proposalMove,actualMove:t.actualMove,override:t.override,confidence:num(d.confidence),topGap:num(d.topGap),entropyBits:num(d.entropyBits),
      search:t.quality&&{agreed:t.quality.agree,boxesGivenUp:t.quality.gap,exact:t.quality.exact,note:t.quality.exact?'Every legal line was solved to the end of the game.':'This game’s own bounded search. A hint, not a verified best line.'}},
    timing:{decisionMs:num(d.totalMs),providerMs:t.providerMs,preparationMs:num(d.featureMs),retries:t.retries,attempts:t.attemptLog.map(({at,...a})=>a)},
    outcome:{boxesTaken:t.gain,movesAgain:bool(turn.commit.data.retainsMove),scoreAfter:allow(turn.commit.data.score,{human:int,jev:int})},
    missing:t.missing,privacy:'Built from an allowlist. Player, account, match and Discord details and the raw provider reply are left out.',reasoning:'Jev returns a choice and probabilities only. No model reasoning is recorded or implied.',report:null};
}
