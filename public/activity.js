// Runs only when Discord launches the game as an Activity (the URL carries frame_id).
// The SDK is vendored at /vendor/ because the page's CSP allows scripts from this origin only.
// The board waits for this step. Opened outside Discord (a copied link still carries frame_id), or with a client that never
// answers the handshake, ready() never settles; the game then continues as a guest. Nothing after ready() runs once the
// limit has passed, so a late answer cannot sign in, start or replace a match.
const READY_TIMEOUT_MS=8000;
export async function signInWithDiscord(api,readyTimeout=READY_TIMEOUT_MS){
  const {DiscordSDK}=await import('/vendor/discord-embedded-app-sdk.js');
  const {clientId}=await api('/api/activity/config');
  const sdk=new DiscordSDK(clientId);
  let timer;
  try{await Promise.race([sdk.ready(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Discord did not answer in time.')),readyTimeout);})]);}
  finally{clearTimeout(timer);}
  const {code}=await sdk.commands.authorize({client_id:clientId,response_type:'code',state:'',prompt:'none',scope:['identify']});
  const session=await api('/api/activity/session','POST',{code});
  await sdk.commands.authenticate({access_token:session.accessToken});
  return {token:session.token,csrf:session.csrf,user:session.user};
}
