import { relative, resolve, sep } from 'node:path';
import { Pool } from 'pg';
import { HttpError } from './listing-details.mjs';

const registrations=new Map();
const maxStateBytes=8*1024*1024;
export function databaseStorage(directory) {
  for(const database of [...registrations.values()].sort((a,b)=>b.directory.length-a.directory.length)){
    const path=relative(database.directory,resolve(directory));
    if(path==='..'||path.startsWith('..'+sep)||path.startsWith(sep))continue;
    return {database,prefix:path.split(sep).join('/')};
  }
  return null;
}

export async function initializeDatabase({ directory, connectionString, namespace = 'sylon', insecureLocal = false,leaseWaitMilliseconds=0,takeoverAfterMilliseconds=20000 }) {
  if (!connectionString) return null;
  if (registrations.has(resolve(directory))) throw new Error('Database storage is already open for this workspace.');
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(namespace)) throw new Error('Choose a valid database namespace.');
  if(!Number.isInteger(leaseWaitMilliseconds)||leaseWaitMilliseconds<0||leaseWaitMilliseconds>180000)throw new Error('Choose a bounded backend startup wait.');
  const url = new URL(connectionString);
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('DATABASE_URL must be a PostgreSQL connection URL.');
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.hostname.endsWith('.pooler.supabase.com') && url.port === '6543') throw new Error('Use the Supabase session pooler on port 5432, not the transaction pooler.');
  if (url.searchParams.get('sslmode') === 'disable' && !(local && insecureLocal)) throw new Error('The online database requires TLS.');
  // Parse explicit fields: connection-string options can otherwise read local
  // certificate files or weaken TLS. The team setup form is untrusted input.
  for(const key of url.searchParams.keys())if(key!=='sslmode')throw new Error('Remove extra database connection options; Sylon manages verified TLS.');
  const pool = new Pool({ host:url.hostname.replace(/^\[|\]$/g,''),port:Number(url.port||5432),
    user:decodeURIComponent(url.username),password:decodeURIComponent(url.password),database:decodeURIComponent(url.pathname.slice(1)),
    max: 6, connectionTimeoutMillis: 12_000, statement_timeout:20_000,
    ssl: local && insecureLocal ? false : { rejectUnauthorized: true } });
  pool.on('error', () => {});
  let lease;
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
    await lease.query('BEGIN');
    await lease.query("SELECT pg_advisory_xact_lock(hashtextextended('sylon-schema-initialization',0))");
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
    await lease.query('COMMIT');
  } catch (error) {
    if(lease)await lease.query('ROLLBACK').catch(()=>{});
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
      if (registrations.get(database.directory)===database)registrations.delete(database.directory);
      lease.release(); await pool.end();
    }
  };
  registrations.set(database.directory,database);
  return database;
}

export async function openPostgresStore(database, name, initial, normalize) {
  const { namespace } = database;
  if (database.stores.has(name)) return database.stores.get(name);
  const loading = (async () => {
    const seed = initial(); normalize(seed);
    await database.query('INSERT INTO sylon_private.state(namespace,name,value) SELECT $1,$2,$3::jsonb WHERE octet_length(($3::jsonb)::text)<=$4 ON CONFLICT DO NOTHING', [namespace, name, JSON.stringify(seed),maxStateBytes]);
    const result = await database.query('SELECT CASE WHEN octet_length(value::text)<=$3 THEN value ELSE NULL END AS value,version FROM sylon_private.state WHERE namespace=$1 AND name=$2', [namespace,name,maxStateBytes]);
    if(!result.rows[0]?.value)throw new HttpError(503,'This workspace exceeds the pilot record-size limit. Ask its owner to export or repair it before continuing.');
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
          const encoded=JSON.stringify(next);
          if(Buffer.byteLength(encoded)>maxStateBytes)throw new HttpError(413,'This workspace reached the pilot record-size limit. Export or archive older records before adding more.');
          if(encoded===JSON.stringify(state))return structuredClone(state);
          // PostgreSQL's jsonb text includes spaces. Bound that same representation
          // on both write and read, so an accepted snapshot is readable on restart.
          const saved = await database.query(`WITH candidate AS (SELECT $3::jsonb AS value), updated AS (
            UPDATE sylon_private.state SET value=candidate.value,version=version+1 FROM candidate
            WHERE namespace=$1 AND name=$2 AND version=$4 AND octet_length(candidate.value::text)<=$5 RETURNING version
          ) SELECT octet_length(value::text) AS bytes,(SELECT version FROM updated) AS version FROM candidate`,
            [namespace,name,encoded,version,maxStateBytes]);
          if(saved.rows[0].bytes>maxStateBytes)throw new HttpError(413,'This workspace reached the pilot record-size limit. Export or archive older records before adding more.');
          if (!saved.rows[0].version) throw new HttpError(409, 'Shared records changed outside this server. Restart Sylon’s backend before retrying.');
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
  const central=registrations.values().next().value;
  if (!central) return { connected: false, kind: 'local' };
  central.requireReady();
  return { connected: true, kind: 'postgres' };
}
export async function closeDatabases(){
  for(const database of [...registrations.values()].reverse())await database.close();
}

export function prepareTeamDatabaseURL(value, password) {
  if (typeof value !== 'string' || value.length > 2048) throw new HttpError(400, 'Copy the URI connection string from Supabase Connect, then paste it here.');
  const input = value.trim();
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
