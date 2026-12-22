const byId = id => document.getElementById(id);
const local = byId('local'), agency = byId('agency'), input = byId('server'), advanced = byId('advanced');
const error = byId('error'), status = byId('status'), cancel = byId('cancel');
const controls = [local, agency, input, byId('connect')];
let state = { firstRun: true, service: false };

const showError = message => { status.textContent = ''; error.textContent = message; error.hidden = false; };
async function run(action) {
  controls.forEach(el => { el.disabled = true; });
  error.hidden = true;
  try { await action(); }
  catch (failure) { showError(failure.message); }
  finally { controls.forEach(el => { el.disabled = false; }); }
}
async function save(data) {
  const saved = await window.sylonConnection.save(data);
  if (saved.error) throw new Error(saved.error);
}
function showAddress() {
  advanced.hidden = false;
  advanced.open = true;
  input.focus();
}

window.sylonConnection.get().then(data => {
  state = data;
  controls.forEach(el => { el.disabled = false; });
  if (data.firstRun) return;
  document.title = 'Workspace connection · Sylon Systems';
  byId('title').textContent = 'Workspace connection';
  byId('lead').textContent = 'Choose where Sylon keeps your work.';
  byId('records').hidden = false;
  advanced.hidden = false;
  cancel.hidden = false;
  input.value = data.origin && !data.usingService ? data.origin : '';
  const current = data.mode === 'local' ? local : data.usingService ? agency : null;
  if (current) current.querySelector('.choice__current').hidden = false;
  else status.textContent = 'Connected to ' + data.origin;
}).catch(failure => showError(failure.message));

local.addEventListener('click', () => run(async () => {
  status.textContent = 'Opening your workspace…';
  await save({ mode: 'local' });
}));
agency.addEventListener('click', () => {
  if (!state.service) return showAddress();
  return run(async () => {
    status.textContent = 'Opening Sylon online…';
    await save({ mode: 'agency' });
  });
});
byId('connection-form').addEventListener('submit', event => {
  event.preventDefault();
  void run(async () => {
    status.textContent = 'Checking the workspace. Free hosting may take a minute to wake up…';
    const result = await window.sylonConnection.test(input.value.trim());
    if (result.error) throw new Error(result.error);
    status.textContent = 'Connected. Opening your agency workspace…';
    await save({ mode: 'online', origin: result.origin });
  });
});
cancel.addEventListener('click', () => window.close());
window.addEventListener('keydown', event => { if (event.key === 'Escape' && !state.firstRun) window.close(); });
