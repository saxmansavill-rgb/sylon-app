// The links that hand a written message to the person's own WhatsApp or email app.
// Windows will not open a link longer than about 2 000 characters, so a longer message is copied instead.
export const linkLimit = 2000;
const encode = value => encodeURIComponent(String(value ?? '').toWellFormed());

export function sendLink(channel, { to = '', subject = '', text = '' }) {
  const link = body => channel === 'whatsapp'
    ? 'https://wa.me/' + String(to).replace(/\D/g, '') + (body ? '?text=' + encode(body) : '')
    : 'mailto:' + encode(to).replace('%40', '@') + '?subject=' + encode(subject) + (body ? '&body=' + encode(body.replace(/\r?\n/g, '\r\n')) : '');
  const full = link(text);
  return full.length <= linkLimit ? { url: full, fits: true } : { url: link(''), fits: false };
}
