import {randomBytes,createHash} from 'node:crypto';

async function json(response){
 const reader=response.body?.getReader();if(!reader)throw new Error('The sign-in server returned an unreadable response.');
 let size=0;const chunks=[];
 try{while(true){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>32_768){await reader.cancel();throw new Error();}chunks.push(Buffer.from(value));}return JSON.parse(Buffer.concat(chunks).toString('utf8'));}
 catch{throw new Error('The sign-in server returned an invalid response.');}finally{reader.releaseLock();}
}
export async function googleDesktopSignIn({origin,inviteToken,fetchResponse=fetch,openBrowser,saveSession,signal,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))}){
 const verifier=randomBytes(32).toString('base64url');
 const challenge=createHash('sha256').update(verifier).digest('base64url');
 if(inviteToken!==undefined&&(!/^[A-Za-z0-9_-]{43}$/.test(inviteToken)))throw new Error('This invitation is invalid. Open its original link.');
 const request=(path,data)=>fetchResponse(origin+path,{method:'POST',redirect:'error',signal:AbortSignal.any([signal??new AbortController().signal,AbortSignal.timeout(15_000)]),headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
 const started=await request('/api/auth/desktop/start',{challenge,...(inviteToken?{inviteToken}:{})});
 const start=await json(started);
 if(!started.ok)throw new Error(start.error||'Google sign-in is unavailable. Use your email.');
 const url=new URL(start.startUrl);
 if(url.origin!==origin||url.pathname!=='/api/auth/google/start'||url.username||url.password||url.hash||url.searchParams.get('desktop')!==start.flowId||!/^[A-Za-z0-9_-]{43}$/.test(start.flowId))throw new Error('The sign-in server returned an invalid browser handoff.');
 const expires=Math.min(Date.parse(start.expiresAt),Date.now()+10*60_000);
 if(!Number.isFinite(expires)||expires<=Date.now())throw new Error('This sign-in request expired. Try again.');
 await openBrowser(url.href);
 while(Date.now()<expires){
  signal?.throwIfAborted();
  const response=await request('/api/auth/desktop/exchange',{flowId:start.flowId,verifier});
  const result=await json(response);
  if(response.status===202){await sleep(2000);continue;}
  if(!response.ok)throw new Error(result.error||'Google sign-in could not be verified. Try again.');
  const cookie=response.headers.get('set-cookie')||'';
  const match=cookie.match(/^sylon_session=([A-Za-z0-9_-]{43});/);
  if(!match||!/(?:^|;)\s*HttpOnly(?:;|$)/i.test(cookie)||!/(?:^|;)\s*SameSite=Strict(?:;|$)/i.test(cookie))throw new Error('The sign-in session could not be verified.');
  if(new URL(origin).protocol==='https:'&&!/(?:^|;)\s*Secure(?:;|$)/i.test(cookie))throw new Error('The sign-in session is not secure.');
  signal?.throwIfAborted();
  await saveSession({value:match[1],seconds:43200});
  return {signedIn:true};
 }
 throw new Error('Google sign-in timed out. Return to Sylon and try again.');
}
