// Events for Google Tag Manager. Without the loader (site-tags.js) there is no dataLayer and nothing here does anything.
// Never pass names, Discord ids, match ids, moves or tokens. The event plan is in docs/GOOGLE-ANALYTICS.md.
const TAG_KEYS=['game_name','opponent','difficulty','ranked','result','method','content_type','content_id','export_format','results_count'];
/** Data layer values persist between pushes, so every push sets every key. */
export function track(event,params={}){
  const values={game_name:'dots-and-boxes',...params};
  globalThis.dataLayer?.push({event,...Object.fromEntries(TAG_KEYS.map(key=>[key,values[key]]))});
}
/* The same match can be open in two tabs. The last report is noted in this browser, so the second tab does not repeat it. */
function counted(id,what){
  try{const last=localStorage.getItem('dots-counted');if(last===`${id} ${what}`||last===`${id} finish`)return true;localStorage.setItem('dots-counted',`${id} ${what}`);}catch{/* Storage is optional. */}
  return false;
}
let tagMatch={};
/** Called whenever the page shows a confirmed match. A match is only a baseline when first seen, so a reload repeats nothing.
    A start is the player's first line, because the page opens a match by itself. A match left before that line has no finish. */
export function trackMatch(match){
  if(!match||match.preview||!globalThis.dataLayer)return;
  const moved=match.state.edges.some(owner=>owner===0),ended=match.status!=='active';
  if(match.id!==tagMatch.id)tagMatch={id:match.id,started:moved,ended};
  // How the match was opened. The match itself turns local and unranked when Jev is unavailable.
  const game={opponent:(match.events?.find(e=>e.type==='match_created')?.data.mode??match.mode)==='jev'?'jev':'local',difficulty:match.difficulty,ranked:Boolean(match.requestedRanked)};
  if(moved&&!tagMatch.started){tagMatch.started=true;if(!counted(match.id,'start'))track('game_start',game);}
  if(!ended||tagMatch.ended)return;
  tagMatch.ended=true;if(!tagMatch.started)return;
  // Running out of time is settled as a forfeit too. The answer to a resignation has no events, but it comes before the deadline.
  const expired=match.finishedAt>=match.expiresAt&&!match.events?.some(e=>e.type==='player_resigned');
  const result=match.status==='completed'?match.outcome:match.status==='forfeit'?expired?'expired':'resigned':'no_contest';
  if(!counted(match.id,'finish'))track('game_finish',{...game,result});
}
/* Sign-in leaves the page, so the click is remembered for this tab and counted once the server names a user. */
const TAG_LOGIN='dots-login-started';
export function loginStarted(){if(globalThis.dataLayer)try{sessionStorage.setItem(TAG_LOGIN,'1');}catch{/* The sign-in is not counted. */}}
export function loginSettled(signedIn){
  if(!globalThis.dataLayer)return;
  try{if(!sessionStorage.getItem(TAG_LOGIN))return;sessionStorage.removeItem(TAG_LOGIN);}catch{return;}
  if(signedIn)track('login',{method:'Discord'});
}
export const trackReport=tab=>track('select_content',{content_type:'report',content_id:tab});
/** Only the file type: the names contain match ids. */
export const trackExport=name=>track('export_data',{export_format:name.split('.').pop()});
