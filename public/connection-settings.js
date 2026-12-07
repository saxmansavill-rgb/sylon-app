export function setupConnectionSettings(){
  if(!window.sylonDesktop)return;
  const section=document.createElement('section');section.className='desktop-preference-content';
  const title=document.createElement('h3');title.textContent='Workspace connection';
  const note=document.createElement('p');note.className='form-note';note.textContent=location.protocol==='sylon:'?'These records are saved on this computer. Connect an online workspace to share work across devices.':'You are connected to '+location.origin+'.';
  const button=document.createElement('button');button.type='button';button.className='sylon-btn button secondary';button.textContent='Choose workspace';
  button.addEventListener('click',()=>window.sylonDesktop.openConnection());
  section.append(title,note,button);document.getElementById('appearance-form').append(section);
}
