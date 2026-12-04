import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

export function serverOrigin(value,{allowLocalTest=false}={}) {
  let url;
  try { url=new URL(value); } catch { throw new Error('Enter the HTTPS address of your Sylon workspace.'); }
  const local=['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if ((url.protocol!=='https:' && !(allowLocalTest && local && url.protocol==='http:')) || url.username || url.password ||
      url.pathname!=='/' || url.search || url.hash) throw new Error('Use a workspace HTTPS address without a path, password or query string.');
  return url.origin;
}
export async function checkServer(value,{allowLocalTest=false,fetchResponse=fetch}={}) {
  const origin=serverOrigin(value,{allowLocalTest});
  let response;
  try { response=await fetchResponse(origin+'/api/server',{redirect:'error',signal:AbortSignal.timeout(65_000),headers:{Accept:'application/json'}}); }
  catch { throw new Error('Could not reach that Sylon server. Free hosting can take a minute to wake up; try again.'); }
  if(!response.ok)throw new Error('That Sylon server is not ready. Check its database connection and try again.');
  let info;
  const reader=response.body?.getReader();
  if(!reader)throw new Error('That server returned an unreadable response.');
  const chunks=[];let size=0;
  try{while(true){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>8192){await reader.cancel();throw new Error('That server returned an invalid response.');}chunks.push(Buffer.from(value));}info=JSON.parse(Buffer.concat(chunks).toString('utf8'));}
  catch{throw new Error('That server returned an invalid response.');}finally{reader.releaseLock();}
  if(info?.product!=='Sylon Systems'||info.protocol!==1||info.mode!=='pilot'||info.storage!=='postgres')throw new Error('This address is not a shared Sylon workspace connected to PostgreSQL.');
  return {origin,version:info.version,setupRequired:info.setupRequired===true};
}
export async function readConnection(directory,options={}) {
  try {
    const data=JSON.parse(await readFile(join(directory,'connection.json'),'utf8'));
    return data.mode==='online'?{mode:'online',origin:serverOrigin(data.origin,options)}:{mode:'local'};
  } catch(error) { if(error.code==='ENOENT')return {mode:'local'}; throw new Error('The saved workspace connection is invalid. Open Workspace connection to choose it again.'); }
}
export async function saveConnection(directory,data,options={}) {
  const saved=data.mode==='online'?{mode:'online',origin:serverOrigin(data.origin,options)}:{mode:'local'};
  if(!['online','local'].includes(data.mode))throw new Error('Choose this Mac or an online workspace.');
  await mkdir(directory,{recursive:true,mode:0o700});
  const file=join(directory,'connection.json');
  await writeFile(file+'.tmp',JSON.stringify(saved)+'\n',{mode:0o600});
  await rename(file+'.tmp',file);
  return saved;
}
