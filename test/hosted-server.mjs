// Runs the real hosted server as a child process for tests; outgoing email and Meta calls are replaced.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const signingKey = Buffer.from('fictional-webhook-signing-key');

const preload = `
import { appendFileSync } from 'node:fs';
const real = globalThis.fetch;
globalThis.fetch = async (input, options) => {
  const url = String(input?.url ?? input);
  if (url === 'https://api.resend.com/emails') { appendFileSync(process.env.TEST_MAILBOX, options.body + '\\n'); return Response.json({ id: 'sent' }); }
  if (url.startsWith('https://api.resend.com/emails/receiving/')) return Response.json({ from: 'Fictional Buyer <buyer@example.test>', subject: 'Viewing enquiry', text: 'Name: Fictional Buyer\\nPhone: 0820000000\\nMessage: Is it available?' });
  if (url.startsWith('https://graph.facebook.com/')) return Response.json({ display_phone_number: '+27 00 000 0000', verified_name: 'Fictional' });
  return real(input, options);
};`;

// `output` collects everything the server prints.
export async function launch(directory, namespace, platformURL, output = []) {
  await writeFile(join(directory, 'preload.mjs'), preload);
  const child = spawn(process.execPath, ['--import', pathToFileURL(join(directory, 'preload.mjs')).href, 'src/server.mjs'], {
    env: { ...process.env, PORT: '0', SYLON_MODE: 'pilot', SYLON_TEAM_ONBOARDING: '1', SYLON_PUBLIC_ORIGIN: 'https://sylon.example.test', SYLON_DATA_DIR: join(directory, 'data'),
      DATABASE_URL: platformURL, SYLON_DATABASE_NAMESPACE: namespace, SYLON_DATABASE_LOCAL_TEST: '1', SYLON_PILOT_ADMIN_TOKEN: 'test-operator-code-that-is-long-enough',
      SYLON_SECRET_KEY: 'test-encryption-key-that-is-long-enough', SYLON_RESEND_API_KEY: 're_fictional', SYLON_MAIL_FROM: 'Sylon <test@example.test>',
      SYLON_INBOUND_EMAIL_DOMAIN: 'in.example.test', SYLON_RESEND_WEBHOOK_SECRET: 'whsec_' + signingKey.toString('base64'), TEST_MAILBOX: join(directory, 'mail.ndjson') },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let errors = ''; child.stderr.on('data', chunk => { errors += chunk; output.push(String(chunk)); });
  child.stdout.on('data', chunk => output.push(String(chunk)));
  const lines = createInterface({ input: child.stdout });
  const address = await Promise.race([
    new Promise(resolve => lines.on('line', line => { if (line.startsWith('Sylon Systems · ')) resolve(line.split(' · ')[1]); })),
    once(child, 'exit').then(([code]) => { throw new Error('Server startup ' + code + ': ' + errors); })]);
  return { address, async stop() { if (child.exitCode !== null) return; const stopped = once(child, 'exit'); child.kill('SIGTERM'); await stopped; } };
}

