import {HttpError} from './listing-details.mjs';

export async function waitForBackgroundWork({work,active=()=>false,timeout=75_000}){
  const deadline=Date.now()+timeout;
  while((work.size||active())&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,25));
  if(work.size||active())throw new HttpError(409,'Work is still finishing. The backend stays drained; retry this handoff shortly.');
}
