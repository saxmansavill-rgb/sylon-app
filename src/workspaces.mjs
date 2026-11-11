import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openAccounts } from './accounts.mjs';
import { openStore } from './store.mjs';
import { createWhatsApp } from './whatsapp.mjs';

export const workspaceIdPattern = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const workspaceId = new RegExp('^' + workspaceIdPattern + '$');

function publicOrigin(value) {
  if (!value) return null;
  const origin = new URL(value);
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) {
    throw new Error('SYLON_PUBLIC_ORIGIN must be an HTTPS origin, such as https://pilot.example.com.');
  }
  return origin;
}

async function readConnections(path) {
  if (!path) return new Map();
  const data = JSON.parse(await readFile(path, 'utf8'));
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid pilot WhatsApp configuration.');
  const connections = new Map();
  const numbers = new Set();
  for (const [id, config] of Object.entries(data)) {
    if (!workspaceId.test(id) || !config || typeof config !== 'object' || Array.isArray(config)) {
      throw new Error('Invalid workspace entry in pilot WhatsApp configuration.');
    }
    const { WHATSAPP_PHONE_NUMBER_ID: number, WHATSAPP_APP_SECRET: secret, WHATSAPP_VERIFY_TOKEN: verify } = config;
    if (typeof number !== 'string' || !/^\d+$/.test(number) || typeof secret !== 'string' || !secret ||
        typeof verify !== 'string' || !verify || numbers.has(number)) {
      throw new Error('Each pilot WhatsApp connection needs one unique phone ID, app secret and verify token.');
    }
    numbers.add(number);
    connections.set(id, config);
  }
  return connections;
}

async function workspaceContext(directory, options) {
  const store = await openStore(directory, { demo: options.demo });
  return { store, photoDirectory: join(directory, 'photos'), whatsapp: createWhatsApp({ store, env: options.env }) };
}

export async function openWorkspaces(directory, env = process.env) {
  const mode = env.SYLON_MODE ?? 'demo';
  if (!['demo', 'pilot'].includes(mode)) throw new Error('SYLON_MODE must be demo or pilot.');
  const origin = publicOrigin(env.SYLON_PUBLIC_ORIGIN);
  if (mode === 'demo') {
    if (origin) throw new Error('SYLON_PUBLIC_ORIGIN requires SYLON_MODE=pilot.');
    const demo = await workspaceContext(directory, { demo: true, env });
    return { mode, demo, origin };
  }

  const root = join(directory, 'pilot');
  const accounts = await openAccounts(root, { adminToken: env.SYLON_PILOT_ADMIN_TOKEN, secure: Boolean(origin) });
  const connections = await readConnections(env.SYLON_PILOT_WHATSAPP_FILE);
  const opened = new Map();
  return {
    mode, origin, accounts,
    get(id) {
      if (!workspaceId.test(id) || !accounts.activeWorkspace(id)) return undefined;
      if (!opened.has(id)) {
        const context = workspaceContext(join(root, 'workspaces', id), { demo: false, env: connections.get(id) ?? {} });
        opened.set(id, context);
        context.catch(() => opened.delete(id));
      }
      return opened.get(id);
    },
    webhook(id) {
      return connections.has(id) ? this.get(id) : undefined;
    }
  };
}
