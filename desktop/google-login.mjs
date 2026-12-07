import {randomBytes,createHash} from 'node:crypto';
import {createServer} from 'node:http';

async function json(response){
 const reader=response.body?.getReader();if(!reader)throw new Error('The sign-in server returned an unreadable response.');
 let size=0;const chunks=[];
 try{while(true){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>32_768){await reader.cancel();throw new Error();}chunks.push(Buffer.from(value));}return JSON.parse(Buffer.concat(chunks).toString('utf8'));}
 catch{throw new Error('The sign-in server returned an invalid response.');}finally{reader.releaseLock();}
}
export async function googleDesktopSignIn({origin,inviteToken,fetchResponse=fetch,openBrowser,saveSession,signal}){
 const verifier=randomBytes(32).toString('base64url');
 const challenge=createHash('sha256').update(verifier).digest('base64url');
 if(inviteToken!==undefined&&inviteToken!==null&&(typeof inviteToken!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(inviteToken)))throw new Error('This invitation is invalid. Open its original link.');
 const lifetime=new AbortController();
 const activeSignal=AbortSignal.any([signal??new AbortController().signal,lifetime.signal]);
 const request=(path,data)=>fetchResponse(origin+path,{method:'POST',redirect:'error',signal:AbortSignal.any([activeSignal,AbortSignal.timeout(15_000)]),headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
 let flowId,returnPort,busy=false,finish,fail;
 const completion=new Promise((resolve,reject)=>{finish=resolve;fail=reject;});
 completion.catch(()=>{});
 const aborted=()=>fail(new Error(signal?.aborted?'Google sign-in cancelled.':'Google sign-in timed out. Return to Sylon and try again.'));
 activeSignal.addEventListener('abort',aborted,{once:true});
 const listener=createServer(async(incoming,response)=>{
  const reply=(status,message)=>{response.writeHead(status,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'",'Referrer-Policy':'no-referrer'});response.end('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Sylon Systems</title><h1>Sylon Systems</h1><p>'+message+'</p></html>');};
  let url;
  try{url=new URL(incoming.url,'http://127.0.0.1:'+returnPort);}catch{return reply(400,'Invalid sign-in return.');}
  const proof=url.searchParams.get('localProof');
  if(incoming.method!=='GET'||incoming.headers.host!=='127.0.0.1:'+returnPort||incoming.headers.origin||incoming.url.length>1024||url.pathname!=='/sylon-google-callback'||
   url.searchParams.get('flowId')!==flowId||!flowId||![...url.searchParams.keys()].every(key=>['flowId','localProof'].includes(key))||!/^[A-Za-z0-9_-]{43}$/.test(proof??''))return reply(400,'This sign-in return does not belong to Sylon on this computer.');
  if(busy)return reply(409,'Sign-in is already being checked. Return to Sylon.');
  busy=true;
  try{
   activeSignal.throwIfAborted();
   const completed=await request('/api/auth/desktop/exchange',{flowId,verifier,localProof:proof});
   const result=await json(completed);
   if(completed.status===401||completed.status===400||completed.status===202){busy=false;return reply(400,'This sign-in return could not be verified. Start again from Sylon.');}
   if(!completed.ok)throw new Error(result.error||'Google sign-in could not be verified. Try again.');
   const cookie=completed.headers.get('set-cookie')||'';
   const match=cookie.match(/^sylon_session=([A-Za-z0-9_-]{43});/);
   if(!match||!/(?:^|;)\s*HttpOnly(?:;|$)/i.test(cookie)||!/(?:^|;)\s*SameSite=Strict(?:;|$)/i.test(cookie))throw new Error('The sign-in session could not be verified.');
   if(new URL(origin).protocol==='https:'&&!/(?:^|;)\s*Secure(?:;|$)/i.test(cookie))throw new Error('The sign-in session is not secure.');
   activeSignal.throwIfAborted();await saveSession({value:match[1],seconds:43200});
   reply(200,'Sign-in complete. You can return to the Sylon app.');finish({signedIn:true});
  }catch(error){reply(400,'Sign-in did not finish. Return to Sylon and try again.');fail(error);}
 });
 let timer;
 try{
 activeSignal.throwIfAborted();
 await new Promise((resolve,reject)=>{listener.once('error',reject);listener.listen(0,'127.0.0.1',resolve);});
 returnPort=listener.address().port;
 const started=await request('/api/auth/desktop/start',{challenge,returnPort,...(inviteToken?{inviteToken}:{})});
 const start=await json(started);
 if(!started.ok)throw new Error(start.error||'Google sign-in is unavailable. Use your email.');
 const url=new URL(start.startUrl);
 if(url.origin!==origin||url.pathname!=='/api/auth/google/start'||url.username||url.password||url.hash||url.searchParams.get('desktop')!==start.flowId||!/^[A-Za-z0-9_-]{43}$/.test(start.flowId))throw new Error('The sign-in server returned an invalid browser handoff.');
 flowId=start.flowId;
 const expires=Math.min(Date.parse(start.expiresAt),Date.now()+10*60_000);
 if(!Number.isFinite(expires)||expires<=Date.now())throw new Error('This sign-in request expired. Try again.');
 timer=setTimeout(()=>lifetime.abort(),expires-Date.now());
 await openBrowser(url.href);
 return await completion;
 }finally{
  clearTimeout(timer);activeSignal.removeEventListener('abort',aborted);
  listener.closeAllConnections();await new Promise(resolve=>listener.close(()=>resolve()));
 }
}
