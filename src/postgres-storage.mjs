import { relative, resolve, sep } from 'node:path';
import { Pool } from 'pg';
import { HttpError } from './listing-details.mjs';

let active;
export function databaseStorage(directory) {
  if (!active) return null;
  const path = relative(active.directory, resolve(directory));
  if (path === '..' || path.startsWith('..' + sep) || path.startsWith(sep)) return null;
  return { database: active, prefix: path.split(sep).join('/') };
}

export async function initializeDatabase({ directory, connectionString, namespace = 'sylon', insecureLocal = false }) {
  if (!connectionString) return null;
  if (active) throw new Error('Database storage is already open.');
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(namespace)) throw new Error('Choose a valid database namespace.');
  const url = new URL(connectionString);
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('DATABASE_URL must be a PostgreSQL connection URL.');
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.hostname.endsWith('.pooler.supabase.com') && url.port === '6543') throw new Error('Use the Supabase session pooler on port 5432, not the transaction pooler.');
  if (url.searchParams.get('sslmode') === 'disable' && !(local && insecureLocal)) throw new Error('The online database requires TLS.');
  // node-postgres must not replace verified TLS with sslmode=require's weaker configuration.
  url.searchParams.delete('sslmode');
  const pool = new Pool({ connectionString: url.href, max: 6, connectionTimeoutMillis: 12_000,
    ssl: local && insecureLocal ? false : { rejectUnauthorized: true } });
  pool.on('error', () => {});
  let lease;
  try {
    lease = await pool.connect();
    await lease.query('CREATE SCHEMA IF NOT EXISTS sylon_private');
    await lease.query('REVOKE ALL ON SCHEMA sylon_private FROM PUBLIC');
    await lease.query(`CREATE TABLE IF NOT EXISTS sylon_private.state (
      namespace text NOT NULL, name text NOT NULL, value jsonb NOT NULL,
      version bigint NOT NULL DEFAULT 1, PRIMARY KEY(namespace,name)
    )`);
    await lease.query(`CREATE TABLE IF NOT EXISTS sylon_private.blobs (
      namespace text NOT NULL, name text NOT NULL, content bytea NOT NULL,
      PRIMARY KEY(namespace,name), CHECK(octet_length(content) <= 5242880)
    )`);
    await lease.query('ALTER TABLE sylon_private.state ENABLE ROW LEVEL SECURITY');
    await lease.query('ALTER TABLE sylon_private.blobs ENABLE ROW LEVEL SECURITY');
    await lease.query('REVOKE ALL ON ALL TABLES IN SCHEMA sylon_private FROM PUBLIC');
    const locked = await lease.query('SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked', ['sylon-writer:' + namespace]);
    if (!locked.rows[0].locked) throw new Error('Another Sylon server owns this database namespace. Run one backend instance.');
  } catch (error) {
    lease?.release(); await pool.end(); throw error;
  }
  let healthy = true;
  const stores = new Map();
  const requireReady = () => { if (!healthy) throw new HttpError(503, 'The shared database connection was lost. Reconnect the server before changing records.'); };
  lease.on('error', () => { healthy = false; });
  lease.on('end', () => { healthy = false; });
  const database = {
    directory: resolve(directory), namespace, pool, stores, requireReady,
    async query(sql, parameters) { requireReady(); return pool.query(sql, parameters); },
    async close() {
      healthy = false;
      if (active === database) active = undefined;
      lease.release(); await pool.end();
    }
  };
  active = database;
  return database;
}

export async function openPostgresStore(database, name, initial, normalize) {
  const { namespace } = database;
  if (database.stores.has(name)) return database.stores.get(name);
  const loading = (async () => {
    const seed = initial(); normalize(seed);
    await database.query('INSERT INTO sylon_private.state(namespace,name,value) VALUES($1,$2,$3::jsonb) ON CONFLICT DO NOTHING', [namespace, name, JSON.stringify(seed)]);
    const result = await database.query('SELECT value,version FROM sylon_private.state WHERE namespace=$1 AND name=$2', [namespace,name]);
    let state = result.rows[0].value;
    let version = result.rows[0].version;
    normalize(state);
    let pending = Promise.resolve();
    return {
      snapshot() { database.requireReady(); return structuredClone(state); },
      update(change) {
        const write = pending.then(async () => {
          database.requireReady();
          const next = structuredClone(state);
          if (await change(next) === false) return structuredClone(state);
          const saved = await database.query('UPDATE sylon_private.state SET value=$3::jsonb,version=version+1 WHERE namespace=$1 AND name=$2 AND version=$4 RETURNING version',
            [namespace,name,JSON.stringify(next),version]);
          if (!saved.rowCount) throw new HttpError(409, 'Shared records changed outside this server. Restart Sylon’s backend before retrying.');
          version = saved.rows[0].version;
          state = next;
          return structuredClone(state);
        });
        pending = write.catch(() => {});
        return write;
      }
    };
  })();
  database.stores.set(name, loading);
  try { return await loading; } catch (error) { database.stores.delete(name); throw error; }
}

export function databaseStatus() {
  if (!active) return { connected: false, kind: 'local' };
  active.requireReady();
  return { connected: true, kind: 'postgres' };
}
