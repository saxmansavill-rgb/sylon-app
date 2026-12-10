// Sends unexpected page errors to this Sylon server, which forwards them to error monitoring with personal
// details removed (src/error-reports.mjs). The server drops them unless monitoring is on and the user is signed in.
(() => {
  const sent = new Set();
  let count = 0;
  function report(kind, error, fallback) {
    const message = String(error?.message ?? fallback ?? '').slice(0, 500);
    const stack = String(error?.stack ?? '').slice(0, 6000);
    const key = message + '|' + stack.slice(0, 300);
    if (!message || message === 'Script error.' || sent.has(key) || count >= 5) return;
    sent.add(key);
    count += 1;
    // Only the page's section name (#listings), never the rest of the address.
    const page = location.pathname + (location.hash.match(/^#[A-Za-z-]*/)?.[0] ?? '');
    fetch('/api/client-errors', { method: 'POST', keepalive: true, credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, type: String(error?.name ?? 'Error').slice(0, 100), message, stack, page }) }).catch(() => {});
  }
  addEventListener('error', event => report('error', event.error, event.message));
  addEventListener('unhandledrejection', event => {
    const reason = event.reason;
    report('rejection', reason instanceof Error ? reason : null, typeof reason === 'string' ? reason : 'Unhandled promise rejection');
  });
})();
