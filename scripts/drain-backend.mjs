const origin=new URL(process.env.SYLON_PUBLIC_ORIGIN||'');
if(origin.protocol!=='https:'||origin.username||origin.password||origin.pathname!=='/'||origin.search||origin.hash)throw new Error('Set the exact Sylon HTTPS public origin.');
const token=process.env.SYLON_PILOT_ADMIN_TOKEN;
if(!token)throw new Error('Supply the server operator token through the environment.');
const response=await fetch(new URL('/api/operator/drain',origin),{method:'POST',redirect:'error',headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(90_000)});
const result=await response.json();
if(!response.ok)throw new Error(result.error||'The backend could not finish draining.');
console.log('The old backend is drained. Verify that the replacement deployment becomes healthy.');
