const form=document.getElementById('connection-form');
const input=document.getElementById('server');
const error=document.getElementById('error');
const status=document.getElementById('status');
const controls=[...form.elements].filter(el=>el.id!=="cancel");
async function run(action){controls.forEach(el=>el.disabled=true);error.hidden=true;try{await action();}catch(failure){error.textContent=failure.message;error.hidden=false;}finally{controls.forEach(el=>el.disabled=false);}}
window.sylonConnection.get().then(data=>{input.value=data.origin||'';status.textContent=data.mode==='online'?'Currently connected to '+data.origin:'Your current records stay on this computer until you choose an online workspace.';}).catch(failure=>{error.textContent=failure.message;error.hidden=false;});
form.addEventListener('submit',event=>{event.preventDefault();void run(async()=>{status.textContent='Checking the shared workspace. Free hosting may take a minute to wake up…';const result=await window.sylonConnection.test(input.value.trim());if(result.error)throw new Error(result.error);status.textContent='Connected. Opening your agency workspace…';const saved=await window.sylonConnection.save({mode:'online',origin:result.origin});if(saved.error)throw new Error(saved.error);});});
document.getElementById('local').addEventListener('click',()=>run(async()=>{const saved=await window.sylonConnection.save({mode:'local'});if(saved.error)throw new Error(saved.error);}));

document.getElementById("cancel").addEventListener("click",()=>window.close());
