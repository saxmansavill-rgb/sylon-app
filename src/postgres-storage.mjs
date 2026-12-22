import { relative, resolve, sep } from 'node:path';
import pg from 'pg';
import { HttpError } from './listing-details.mjs';
import { migrationFiles } from './migrations.mjs';
import { committedStore } from './committed-store.mjs';
import { batches, initialPositions, joinState, planChanges, rowCounts, splitState, trackSaved } from './record-layout.mjs';

const { Client, Pool } = pg;
const registrations=new Map();
export function databaseStorage(directory) {
  for(const database of [...registrations.values()].sort((a,b)=>b.directory.length-a.directory.length)){
    const path=relative(database.directory,resolve(directory));
    if(path==='..'||path.startsWith('..'+sep)||path.startsWith(sep))continue;
    return {database,prefix:path.split(sep).join('/')};
  }
  return null;
}

// Connection settings for a Sylon database URL: verified TLS, session pooler only, no extra URL options.
export function postgresOptions(connectionString, { insecureLocal = false } = {}) {
  const url = new URL(connectionString);
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('DATABASE_URL must be a PostgreSQL connection URL.');
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.hostname.endsWith('.pooler.supabase.com') && url.port === '6543') throw new Error('Use the Supabase session pooler on port 5432, not the transaction pooler.');
  if (url.searchParams.get('sslmode') === 'disable' && !(local && insecureLocal)) throw new Error('The online database requires TLS.');
  // Parse explicit fields: connection-string options can otherwise read local
  // certificate files or weaken TLS. The team setup form is untrusted input.
  for(const key of url.searchParams.keys())if(key!=='sslmode')throw new Error('Remove extra database connection options; Sylon manages verified TLS.');
  return { host:url.hostname.replace(/^\[|\]$/g,''),port:Number(url.port||5432),
    user:decodeURIComponent(url.username),password:decodeURIComponent(url.password),database:decodeURIComponent(url.pathname.slice(1)),
    ssl: local && insecureLocal ? false : { rejectUnauthorized: true } };
}

// Creates or upgrades the sylon_private schema in one transaction. Used at start and by the restore script.
export async function prepareSchema(client) {
  await client.query('BEGIN');
  try {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('sylon-schema-initialization',0))");
    await client.query('CREATE SCHEMA IF NOT EXISTS sylon_private');
    await client.query('REVOKE ALL ON SCHEMA sylon_private FROM PUBLIC');
    await client.query(`CREATE TABLE IF NOT EXISTS sylon_private.state (
      namespace text NOT NULL, name text NOT NULL, value jsonb NOT NULL,
      version bigint NOT NULL DEFAULT 1, PRIMARY KEY(namespace,name)
    )`);
    await client.query(`CREATE TABLE IF NOT EXISTS sylon_private.blobs (
      namespace text NOT NULL, name text NOT NULL, content bytea NOT NULL,
      PRIMARY KEY(namespace,name), CHECK(octet_length(content) <= 5242880)
    )`);
    // Only where it is still off: changing a table waits for everyone reading it, such as a nightly backup.
    const unprotected=(await client.query("SELECT relname FROM pg_class WHERE relnamespace='sylon_private'::regnamespace AND relname IN ('state','blobs') AND NOT relrowsecurity")).rows.map(row=>row.relname);
    for(const table of ['state','blobs'])if(unprotected.includes(table))await client.query('ALTER TABLE sylon_private.'+table+' ENABLE ROW LEVEL SECURITY');
    await client.query('CREATE TABLE IF NOT EXISTS sylon_private.migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const applied=new Set((await client.query('SELECT id FROM sylon_private.migrations')).rows.map(row=>row.id));
    for(const migration of await migrationFiles('postgres')){
      if(applied.has(migration.id))continue;
      await client.query(migration.sql);
      await client.query('INSERT INTO sylon_private.migrations(id) VALUES($1)',[migration.id]);
    }
    await client.query('REVOKE ALL ON ALL TABLES IN SCHEMA sylon_private FROM PUBLIC');
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

export async function initializeDatabase({ directory, connectionString, namespace = 'sylon', insecureLocal = false,leaseWaitMilliseconds=0,takeoverAfterMilliseconds=20000,team=false }) {
  if (!connectionString) return null;
  if (registrations.has(resolve(directory))) throw new Error('Database storage is already open for this workspace.');
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(namespace)) throw new Error('Choose a valid database namespace.');
  if(!Number.isInteger(leaseWaitMilliseconds)||leaseWaitMilliseconds<0||leaseWaitMilliseconds>180000)throw new Error('Choose a bounded backend startup wait.');
  const pool = new Pool({ ...postgresOptions(connectionString, { insecureLocal }), max: 6, connectionTimeoutMillis: 12_000, statement_timeout:20_000 });
  pool.on('error', () => {});
  let lease,openedFull=false;
  try {
    lease = await pool.connect();
    const started=Date.now(),deadline=started+leaseWaitMilliseconds;
    // Hosts such as Render keep the old instance running until the new one opens its port, and the new one
    // cannot open its port without the writer lease. After a short grace period the new instance ends the
    // old instance's lease connection; the old instance then refuses writes (requireReady) until it stops.
    const takeoverAt=leaseWaitMilliseconds>0?started+Math.min(takeoverAfterMilliseconds,Math.floor(leaseWaitMilliseconds/2)):Infinity;
    let waiting=false,tookOver=false;
    while(true){
      const locked=await lease.query('SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked',['sylon-writer:'+namespace]);
      if(locked.rows[0].locked)break;
      if(Date.now()>=deadline)throw new Error('Another Sylon server owns this database namespace. Run one backend instance.');
      if(!waiting){waiting=true;console.log('Sylon startup waiting for the previous backend to drain.');}
      if(!tookOver&&Date.now()>=takeoverAt){
        tookOver=true;
        const ended=await lease.query(`SELECT pg_terminate_backend(l.pid) AS ended FROM pg_locks l
          WHERE l.locktype='advisory' AND l.granted AND l.objsubid=1 AND l.pid<>pg_backend_pid()
            AND l.database=(SELECT oid FROM pg_database WHERE datname=current_database())
            AND l.classid::bigint=((hashtextextended($1,0)>>32)&4294967295) AND l.objid::bigint=(hashtextextended($1,0)&4294967295)`,['sylon-writer:'+namespace]);
        console.log(ended.rowCount?'Sylon took over the database lease from the previous backend.':'Sylon could not find the previous backend lease; still waiting.');
      }
      await new Promise(resolve=>setTimeout(resolve,250));
    }
    // Independent team namespaces may share one physical Supabase project.
    // Serialize catalog changes as well as holding each namespace's writer lease.
    // A full database is read-only. A team that already has records in today's layout opens anyway, so it can still
    // read them. It holds the same writer lease as ever, and every save is refused by the database itself.
    await prepareSchema(lease).catch(async error=>{
      if(!team||!notAccepting(error)||!await holdsCurrentRecords(lease,namespace))throw error;
      openedFull=true;
    });
  } catch (error) {
    if(lease)await lease.query('ROLLBACK').catch(()=>{});
    lease?.release(); await pool.end(); throw error;
  }
  let healthy = true;
  const stores = new Map();
  const requireReady = () => {
    if (healthy) return;
    throw team ? teamDatabaseUnavailable() : new HttpError(503, 'The shared database connection was lost. Reconnect the server before changing records.');
  };
  // A team's owner can change the database password while Sylon runs; say so instead of failing without a reason.
  const reachable = error => {
    if (!team) return error;
    const refused = notAccepting(error);
    if (refused) return refused;
    const known = databaseConnectionError(error);
    return known && known !== error && !['57014', '42501'].includes(error.code) ? teamDatabaseUnavailable() : error;
  };
  lease.on('error', () => { healthy = false; });
  lease.on('end', () => { healthy = false; });
  const database = {
    directory: resolve(directory), namespace, pool, stores, requireReady, openedFull,
    get healthy() { return healthy; },
    // New connections of the pool are built from its options, so they use this from now on. Open ones, including
    // the writer lease, stay signed in.
    setPassword(password) { pool.options.password = password; },
    async query(sql, parameters) { requireReady(); try { return await pool.query(sql, parameters); } catch (error) { throw reachable(error); } },
    async transaction(work) {
      requireReady();
      const client = await pool.connect().catch(error => { throw reachable(error); });
      let refused = null;
      try { await client.query('BEGIN'); const result = await work(client); await client.query('COMMIT'); return result; }
      catch (error) { await client.query('ROLLBACK').catch(() => {}); refused = team ? notAccepting(error) : null; throw refused ?? error; }
      // A refused connection may stay read-only after the space is freed, so the next save starts a fresh one.
      finally { client.release(Boolean(refused)); }
    },
    async close() {
      healthy = false;
      if (registrations.get(database.directory)===database)registrations.delete(database.directory);
      lease.release(); await pool.end();
    }
  };
  registrations.set(database.directory,database);
  return database;
}

const changedElsewhere = () => new HttpError(409, 'Shared records changed outside this server. Restart Sylon’s backend before retrying.');

// One store = one settings row in store_meta plus one row per record in records (see record-layout.mjs).
async function loadStore(database, name) {
  const { namespace } = database;
  const meta = await database.query('SELECT value,version FROM sylon_private.store_meta WHERE namespace=$1 AND name=$2', [namespace, name]);
  if (!meta.rowCount) return null;
  const result = await database.query('SELECT collection,id,position,value FROM sylon_private.records WHERE namespace=$1 AND name=$2 ORDER BY collection,position,id', [namespace, name]);
  const rows = new Map(); const positions = new Map();
  for (const row of result.rows) {
    if (!rows.has(row.collection)) { rows.set(row.collection, []); positions.set(row.collection, new Map()); }
    rows.get(row.collection).push(row.value);
    positions.get(row.collection).set(row.id, row.position);
  }
  return { state: joinState(meta.rows[0].value, rows), version: Number(meta.rows[0].version), positions };
}

async function upsertRows(client, namespace, name, rows) {
  for (const group of batches(rows)) {
    await client.query(`INSERT INTO sylon_private.records(namespace,name,collection,id,position,value)
      SELECT $1,$2,u.collection,u.id,u.position,u.value::jsonb FROM unnest($3::text[],$4::text[],$5::float8[],$6::text[]) AS u(collection,id,position,value)
      ON CONFLICT (namespace,name,collection,id) DO UPDATE SET position=excluded.position,value=excluded.value,updated_at=now()`,
    [namespace, name, group.map(row => row.collection), group.map(row => row.id), group.map(row => row.position), group.map(row => row.text)]);
  }
}

// First open of a store in the record layout. A store saved by an earlier version (one JSON value in
// sylon_private.state) is converted; its old row stays as the backup (see
// eraseConverted). A new store starts from its seed.
async function createStore(database, name, initial, normalize) {
  const { namespace } = database;
  const legacy = await database.query('SELECT value FROM sylon_private.state WHERE namespace=$1 AND name=$2', [namespace, name]);
  // An earlier version's value is copied as saved (it is normalized in memory on load, like the JSON files);
  // a new store saves its normalized seed.
  const state = legacy.rowCount ? legacy.rows[0].value : initial();
  if (!legacy.rowCount) normalize(state);
  const { meta, rows } = splitState(state);
  const expected = rowCounts(state);
  const upserts = [];
  for (const [collection, items] of rows) {
    const positions = initialPositions(items);
    for (const item of items) upserts.push({ collection, id: item.id, position: positions.get(item.id), text: JSON.stringify(item) });
  }
  await database.transaction(async client => {
    const created = await client.query(`INSERT INTO sylon_private.store_meta(namespace,name,value,converted_at) VALUES($1,$2,$3::jsonb,$4)
      ON CONFLICT DO NOTHING RETURNING version`, [namespace, name, JSON.stringify(meta), legacy.rowCount ? new Date() : null]);
    if (!created.rowCount) return; // created meanwhile; load what is there
    await upsertRows(client, namespace, name, upserts);
    const counted = await client.query('SELECT collection,count(*)::int AS rows FROM sylon_private.records WHERE namespace=$1 AND name=$2 GROUP BY collection', [namespace, name]);
    const actual = Object.fromEntries(counted.rows.map(row => [row.collection, row.rows]));
    for (const collection of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
      if ((expected[collection] ?? 0) !== (actual[collection] ?? 0)) throw new Error('Record conversion check failed for ' + name + '/' + collection + ': expected ' + (expected[collection] ?? 0) + ', wrote ' + (actual[collection] ?? 0) + '.');
    }
    if (legacy.rowCount) console.error('Sylon converted ' + name + ' to record storage: ' + (Object.entries(expected).map(([key, count]) => key + ' ' + count).join(', ') || 'no records') + '.');
  });
  return loadStore(database, name);
}

export async function openPostgresStore(database, name, initial, normalize) {
  const { namespace } = database;
  if (database.stores.has(name)) return database.stores.get(name);
  const loading = (async () => {
    const loaded = await loadStore(database, name) ?? await createStore(database, name, initial, normalize);
    let { version } = loaded;
    let saved;
    const store = await committedStore({ loaded: loaded.state, normalize, ready: () => database.requireReady(), async save(_previous, next) {
      const plan = planChanges(saved, next);
      if (!plan.changed) return;
      version = await database.transaction(async client => {
        const bumped = await client.query(`UPDATE sylon_private.store_meta SET value=CASE WHEN $4 THEN $3::jsonb ELSE value END,version=version+1
          WHERE namespace=$1 AND name=$2 AND version=$5 RETURNING version`, [namespace, name, plan.metaText, plan.metaChanged, version]);
        if (!bumped.rowCount) throw changedElsewhere();
        if (plan.dropped.length) await client.query('DELETE FROM sylon_private.records WHERE namespace=$1 AND name=$2 AND collection=ANY($3::text[])', [namespace, name, plan.dropped]);
        for (const group of batches(plan.deletes)) {
          await client.query(`DELETE FROM sylon_private.records r USING unnest($3::text[],$4::text[]) AS d(collection,id)
            WHERE r.namespace=$1 AND r.name=$2 AND r.collection=d.collection AND r.id=d.id`, [namespace, name, group.map(row => row.collection), group.map(row => row.id)]);
        }
        await upsertRows(client, namespace, name, plan.upserts);
        return Number(bumped.rows[0].version);
      });
      plan.commit();
    } });
    saved = trackSaved(loaded.state, loaded.positions); // loaded.state is frozen now
    return store;
  })();
  database.stores.set(name, loading);
  try { return await loading; } catch (error) { database.stores.delete(name); throw error; }
}

// Erases what a store held before it was converted to records. Someone who deletes their account, or closes their agency,
// must not stay in that old copy, nor in the backups made from it.
export async function eraseConverted(directory, names) {
  const found = databaseStorage(directory);
  await found?.database.query(`DELETE FROM sylon_private.state old USING sylon_private.store_meta current
    WHERE old.namespace=$1 AND old.name=ANY($2::text[]) AND current.namespace=old.namespace AND current.name=old.name`,
  [found.database.namespace, names.map(name => found.prefix ? found.prefix + '/' + name : name)]);
}

export function databaseStatus() {
  const central=registrations.values().next().value;
  if (!central) return { connected: false, kind: 'local' };
  central.requireReady();
  return { connected: true, kind: 'postgres' };
}
export async function closeDatabases(){
  for(const database of [...registrations.values()].reverse())await database.close();
}

// A full Supabase project turns read-only: records can still be read, and every save is refused.
const notAccepting = error => ['25006', '53100'].includes(error?.code)
  ? Object.assign(new HttpError(503, 'The database is not accepting changes, so this was not saved. It may be full: the agency owner should check its size in Supabase.'), { full: true })
  : null;

// Whether there is something to read without changing anything first: this namespace has records, and no upgrade of
// the layout is waiting.
async function holdsCurrentRecords(client, namespace) {
  try {
    const applied = new Set((await client.query('SELECT id FROM sylon_private.migrations')).rows.map(row => row.id));
    if ((await migrationFiles('postgres')).some(migration => !applied.has(migration.id))) return false;
    return Boolean((await client.query('SELECT 1 FROM sylon_private.store_meta WHERE namespace=$1 LIMIT 1', [namespace])).rowCount);
  } catch { return false; }
}

// What members see when their agency's database cannot be used. The app offers the owner a way to reconnect it.
export const teamDatabaseUnavailable = () => Object.assign(new HttpError(503, 'Your agency’s database is unavailable. The agency owner needs to reconnect it.'), { unavailable: true });

// Proves a team connection string with one short-lived connection, without touching the writer lease.
export async function checkDatabaseConnection(connectionString, { insecureLocal = false } = {}) {
  const client = new Client({ ...postgresOptions(connectionString, { insecureLocal }), connectionTimeoutMillis: 12_000, statement_timeout: 20_000 });
  client.on('error', () => {});
  try { await client.connect(); await client.query('SELECT 1'); }
  finally { client.end().catch(() => {}); }
}

// What went wrong while connecting a team database, in words its owner can act on. The messages are fixed text:
// nothing from the driver's error (which can name the user and host) is passed on. Null when the cause is unknown.
export function databaseConnectionError(error) {
  if (error instanceof HttpError) return error;
  const code = String(error?.code ?? error?.errors?.[0]?.code ?? '');
  const text = String(error?.message ?? '');
  const problem = (status, message) => Object.assign(new HttpError(status, message), { database: true });
  if (['25006', '53100'].includes(code)) return problem(503, 'This database is not accepting changes. It may be full: check its size in Supabase, then try again.');
  if (text.startsWith('Another Sylon server')) return problem(409, 'Another Sylon server is already using this database for your agency. Wait a minute, then try again.');
  if (/circuit ?breaker|too many authentication/i.test(text)) return problem(503, 'Supabase has paused sign-ins after several wrong passwords. Wait a few minutes, check your database password, then try again.');
  if (code === '28P01' || /password authentication failed/i.test(text)) return problem(400, 'The database password was not accepted. Use the password you chose for this Supabase project, not your Supabase account password.');
  if (/tenant or user not found|tenant\/user\b.*not found|project (is )?(paused|inactive)/i.test(text)) {
    return problem(400, 'Supabase could not find this project. It may be paused or deleted. Free projects pause after a quiet week: if yours is paused, open it in your Supabase dashboard, choose Resume project, wait a few minutes and try again. If it was deleted, copy the URI of your new project.');
  }
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code)) return problem(400, 'Sylon could not verify the security certificate of this database, so it did not connect. Ask whoever runs your Sylon server to check it.');
  if (code === 'ETIMEDOUT' || code === '57014' || /time(d )?[ -]?out/i.test(text)) return problem(503, 'The database took too long to answer. Check that the project is not paused in your Supabase dashboard, then try again.');
  if (code === '53300' || /max clients|too many (clients|connections)/i.test(text)) return problem(503, 'This database has too many open connections. Wait a minute, then try again.');
  if (['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ENETUNREACH', 'EHOSTUNREACH'].includes(code) || /connection terminated unexpectedly/i.test(text)) {
    return problem(400, 'Sylon could not reach that database address. Copy the URI from Supabase Connect again, then try once more.');
  }
  if (code === '42501') return problem(400, 'This database user cannot create the tables Sylon needs. Copy the URI from Supabase Connect again without changing the user name.');
  return null;
}

export function prepareTeamDatabaseURL(value, password) {
  if (typeof value !== 'string' || value.length > 2048) throw new HttpError(400, 'Copy the URI connection string from Supabase Connect, then paste it here.');
  const input = value.replace(/^[\s"'\u201c\u2018]+|[\s"'\u201d\u2019]+$/g, '');
  const only = 'Copy only the URI starting with postgresql:// from Supabase Connect.';
  if (/^psql\b/i.test(input)) throw new HttpError(400, 'That is a psql command. ' + only);
  if (/^(export\s+)?[A-Z_]*DATABASE_URL\s*=/i.test(input)) throw new HttpError(400, 'Leave out DATABASE_URL=. ' + only);
  if (!/^postgres(?:ql)?:\/\//i.test(input)) throw new HttpError(400, 'Copy only the URI starting with postgresql://. Do not copy a psql command, quotation marks or DATABASE_URL=.');
  let url;
  try { url = new URL(input); } catch { throw new HttpError(400, 'The connection string could not be read. Copy the URI again and enter your database password in the separate field.'); }
  if (password !== undefined && password !== '') {
    if (typeof password !== 'string' || password.length > 1024) throw new HttpError(400, 'Enter your database password in the password field.');
    url.password = encodeURIComponent(password);
  }
  let decodedPassword;
  try { decodedPassword = decodeURIComponent(url.password); } catch { throw new HttpError(400, 'The password in this URI is not encoded correctly. Copy the original URI and enter your password in the separate field.'); }
  if (!url.password || (!(typeof password === 'string' && password.length) && /\[.*password.*\]|YOUR.PASSWORD/i.test(decodedPassword))) {
    throw new HttpError(400, 'Enter the database password you chose when creating the Supabase project. Sylon will replace the password placeholder for you.');
  }
  if (url.href.length > 2048) throw new HttpError(400, 'The connection string is too long. Copy the URI from Supabase again.');
  return url.href;
}

export function validateTeamDatabaseURL(value,{allowLocalTest=false}={}){
  let url;
  try{url=new URL(value);}catch{throw new HttpError(400,'Copy only the URI starting with postgresql:// from Supabase Connect. Enter your database password in the separate field.');}
  const local=['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  const testLocal=allowLocalTest&&local;
  if (url.hostname.endsWith('.supabase.co') && !testLocal) throw new HttpError(400, 'Direct connection is selected. In Supabase Connect, change Method to Session pooler, then copy its URI on port 5432.');
  const allowedHost=url.hostname.endsWith('.pooler.supabase.com')||testLocal;
  const allowedPort=Number(url.port||5432)===5432||testLocal;
  if (Number(url.port) === 6543 && !testLocal) throw new HttpError(400, 'Use the session pooler, not the transaction pooler. In Supabase Connect, choose Session pooler on port 5432 and copy its URI again.');
  if(!['postgres:','postgresql:'].includes(url.protocol)||!url.username||!url.password||!allowedHost||!allowedPort){
    throw new HttpError(400,'Use the Supabase session pooler on port 5432, including your database username and password.');
  }
  for(const key of url.searchParams.keys())if(key!=='sslmode')throw new HttpError(400,'Remove extra connection options from the Supabase URL.');
  if(url.searchParams.get('sslmode')==='disable'&&!(allowLocalTest&&local))throw new HttpError(400,'The team database must use verified TLS.');
  return url.href;
}
