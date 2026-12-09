// Node reads NODE_EXTRA_CA_CERTS only when it starts, so a value from `node --env-file=...` is ignored. Scripts run
// that way call this first, so the certificate it names (such as the Supabase root CA in .env.supabase-ca.pem) is
// trusted too. On Render the variable is set before start-up, and this does nothing.
import { readFileSync } from 'node:fs';
import tls from 'node:tls';

export function trustExtraCertificates(file = process.env.NODE_EXTRA_CA_CERTS) {
  if (!file || typeof tls.setDefaultCACertificates !== 'function' || tls.getCACertificates('extra').length) return false;
  tls.setDefaultCACertificates([...tls.getCACertificates('default'), readFileSync(file, 'utf8')]);
  return true;
}
