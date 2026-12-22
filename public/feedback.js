// Send feedback: opens the person's own email app with a message they can read first, or lets them copy it.
// It carries the version, the kind of computer and what they typed. No record ever goes into it.
export const feedbackAddress = 'sylonsystems@gmail.com';
const prompts = [
  ['doing', 'What were you doing?'],
  ['wrong', 'What went wrong or was confusing?'],
  ['wish', 'What would you love to see?']
];

export function systemName(userAgent, desktop) {
  const system = /iPhone|iPad/.test(userAgent) ? 'iPhone or iPad' : /Android/.test(userAgent) ? 'Android' : /Mac OS X/.test(userAgent) ? 'Mac'
    : /Windows/.test(userAgent) ? 'Windows' : /Linux/.test(userAgent) ? 'Linux' : 'Unknown system';
  return system + ', ' + (desktop ? 'desktop app' : 'web browser');
}

export function feedbackText(answers, version, system) {
  return prompts.map(([name, label]) => label + '\n' + (answers[name]?.trim() || '-') + '\n').join('\n') +
    '\n' + (version || 'Sylon') + '\n' + system;
}

export function mailLink(text) {
  return 'mailto:' + feedbackAddress + '?subject=' + encodeURIComponent('Sylon feedback') + '&body=' + encodeURIComponent(text.replaceAll('\n', '\r\n'));
}

async function copy(text, field) {
  try { await navigator.clipboard.writeText(text); return true; }
  catch {
    // The desktop app gives pages no clipboard permission; copying a selection still works.
    const holder = document.createElement('textarea');
    holder.value = text;
    holder.className = 'sr-only';
    field.after(holder);
    holder.select();
    const copied = document.execCommand('copy');
    holder.remove();
    return copied;
  }
}

export function setupFeedback({ version }) {
  const byId = id => document.getElementById(id);
  const dialog = byId('feedback-dialog');
  const form = byId('feedback-form');
  const preview = byId('feedback-preview');
  const open = byId('feedback-email');
  const status = byId('feedback-status');

  function update() {
    const text = feedbackText(Object.fromEntries(new FormData(form)), version(), systemName(navigator.userAgent, Boolean(window.sylonDesktop || window.sylonLaunch || document.documentElement.hasAttribute('data-desktop'))));
    preview.value = 'To: ' + feedbackAddress + '\nSubject: Sylon feedback\n\n' + text;
    open.href = mailLink(text);
    // Some email apps cut a very long link short.
    byId('feedback-long').hidden = open.href.length < 1900;
    status.textContent = '';
    return text;
  }
  form.addEventListener('input', update);
  form.addEventListener('submit', event => event.preventDefault());
  byId('feedback-copy').addEventListener('click', async () => {
    update();
    status.textContent = await copy(preview.value, preview) ? 'Copied. Paste it into any email or message.' : 'Select the text above and copy it.';
  });
  open.addEventListener('click', () => { status.textContent = 'Your email app should open. If it does not, use Copy.'; });
  dialog.querySelector('.close').addEventListener('click', () => dialog.close());

  return { open() {
    if (dialog.open) return;
    update();
    dialog.showModal();
    byId('feedback-title').focus();
  } };
}
