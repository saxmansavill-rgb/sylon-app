// What the desktop app may hand to the person's own apps: email, secure web pages and a plain phone number to call.
export function mayOpenExternally(url) {
  if (url.protocol === 'mailto:') return true;
  if (url.protocol === 'tel:') return /^tel:\+?\d+$/.test(url.href);
  return url.protocol === 'https:' && !url.username && !url.password;
}
