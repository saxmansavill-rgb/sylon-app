import { constants } from 'node:fs';
import { open, readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { openAccounts } from './accounts.mjs';
import { openStore } from './store.mjs';
import { createWhatsApp } from './whatsapp.mjs';
import { createBrain } from './brain.mjs';
import { openLocalAI } from './local-ai.mjs';
import { openHostedAI } from './hosted-ai.mjs';
import { checkDatabaseConnection,databaseConnectionError,databaseStorage,initializeDatabase,teamDatabaseUnavailable,validateTeamDatabaseURL } from './postgres-storage.mjs';
import { sqliteStorage } from './sqlite-storage.mjs';
import { HttpError } from './listing-details.mjs';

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

// A team can connect or change its WhatsApp number while the server runs. Callers keep one object; the connection inside it is replaced.
function swappable(initial) {
  let inner = initial;
  const wrapper = { replace(next) { inner = next; }, get status() { return inner.status; } };
  return new Proxy(wrapper, { get(target, key) {
    if (key in target) return Reflect.get(target, key);
    const value = inner[key];
    return typeof value === 'function' ? value.bind(inner) : value;
  } });
}

async function workspaceContext(directory, options) {
  const store = await openStore(directory, { demo: options.demo });
  const brain = options.pilot&&!options.localPolicy ? createBrain({ store, env: options.brainEnv }) : null;
  const localAI = options.desktop ? await openLocalAI({ directory, store }) : null;
  let hostedEnv=options.hostedEnv ?? options.brainEnv ?? {};
  if(options.desktop){
    const secretFile=join(directory,'hosted-ai-secret');
    await mkdir(directory,{recursive:true,mode:0o700});
    let secret;
    let secretHandle;
    try{
      secretHandle=await open(secretFile,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
      const info=await secretHandle.stat();
      if(!info.isFile()||info.size>256||(process.platform!=='win32'&&((info.mode&0o077)||info.uid!==process.getuid())))throw new Error('The local AI storage key must be a private file owned by this user.');
      secret=await secretHandle.readFile('utf8');
      if(!/^[A-Za-z0-9_-]{64}$/.test(secret))throw new Error('The local AI storage key is invalid.');
    }
    catch(error){if(error.code!=='ENOENT')throw error;secret=randomBytes(48).toString('base64url');await writeFile(secretFile,secret,{flag:'wx',mode:0o600});}
    finally{await secretHandle?.close();}
    hostedEnv={...hostedEnv,SYLON_SECRET_KEY:secret};
  }
  // Every workspace may opt in to its own API key. Managed teams get only the encryption secret, never the operator's OPENAI_API_KEY.
  const hostedAI=options.desktop||options.pilot?await openHostedAI({directory,store,env:hostedEnv}):null;
  const makeWhatsApp = env => options.whatsappFactory({ store, env, brain, active: options.active, pilot: options.pilot });
  const whatsapp = swappable(makeWhatsApp(options.env));
  if (whatsapp.status.configured) options.trackBackground(whatsapp.recover().catch(() => console.error('WhatsApp reply recovery failed.')));
  return { store, brain, localAI, hostedAI, photoDirectory: join(directory, 'photos'), documentDirectory: join(directory, 'documents'), whatsapp, makeWhatsApp };
}

async function pilotBrainEnvironment(directory, env) {
  if (env.OPENAI_API_KEY?.trim() || env.SYLON_PUBLIC_ORIGIN) return env;
  let file;
  try {
    file = await open(join(directory, 'openai-api-key'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await file.stat();
    if (!info.isFile() || (info.mode & 0o077) || info.uid !== process.getuid() || info.size > 1024) {
      throw new Error('The local OpenAI key must be a private file owned by the server user.');
    }
    return { ...env, OPENAI_API_KEY: (await file.readFile('utf8')).trim() };
  } catch (error) {
    if (error.code === 'ENOENT') return env;
    throw error;
  } finally {
    await file?.close();
  }
}

export async function openWorkspaces(directory, env = process.env,{whatsappFactory=createWhatsApp,onContext=()=>{}}={}) {
  const backgroundWork=new Set();
  const trackBackground=promise=>{backgroundWork.add(promise);promise.then(()=>backgroundWork.delete(promise),()=>backgroundWork.delete(promise));return promise;};
  const mode = env.SYLON_MODE ?? 'demo';
  if (!['demo', 'desktop', 'pilot'].includes(mode)) throw new Error('Invalid Sylon workspace mode.');
  const origin = publicOrigin(env.SYLON_PUBLIC_ORIGIN);
  if (mode !== 'pilot') {
    if (origin) throw new Error('SYLON_PUBLIC_ORIGIN requires SYLON_MODE=pilot.');
    const local = await workspaceContext(directory, { demo: mode === 'demo', desktop: mode === 'desktop', env: mode === 'desktop' ? {} : env,whatsappFactory,trackBackground,localPolicy:mode==='desktop' });
    return { mode, local, origin, backgroundWork,leadContexts: () => [['demo', local]] };
  }

  const root = join(directory, 'pilot');
  const accounts = await openAccounts(root, { adminToken: env.SYLON_PILOT_ADMIN_TOKEN, secure: Boolean(origin),secretKey:env.SYLON_SECRET_KEY,onboardingEnabled:env.SYLON_TEAM_ONBOARDING==='1' });
  const connections = await readConnections(env.SYLON_PILOT_WHATSAPP_FILE);
  let brainEnv = await pilotBrainEnvironment(directory, env);
  if(env.SYLON_TEAM_ONBOARDING==='1'){
    // Each managed team brings its own provider key and budget. Never expose the
    // platform operator's credential through either assistant or WhatsApp brain.
    const {OPENAI_API_KEY:ignored,...teamEnvironment}=brainEnv;
    brainEnv=teamEnvironment;
  }
  const opened = new Map();
  const teamDatabases=new Map();
  const connectingTeams=new Map();
  // Every signed-in app keeps asking while a database is unreachable. Waiting between tries keeps Supabase from
  // pausing sign-ins for repeated wrong passwords. A newly saved connection string is tried at once.
  const failedTeams=new Map(),retryAfterMilliseconds=15_000;
  // The writer lease was lost, so the workspace is opened afresh from what the database holds.
  const forgetTeam=id=>{
    const existing=teamDatabases.get(id);
    teamDatabases.delete(id);opened.delete(id);
    return existing?.database.close().catch(()=>{});
  };
  const connectionFailure=error=>{
    const known=databaseConnectionError(error);
    if(known!==error)console.error('A team database connection failed.',error.code??error.name);
    return known??Object.assign(new HttpError(503,'Sylon could not connect to this database. Check the URI and password, then try again.'),{database:true});
  };
  const checkedURL=value=>validateTeamDatabaseURL(value,{allowLocalTest:env.SYLON_DATABASE_LOCAL_TEST==='1'});
  let teamResolver, channelResolver;
  const workspaces = {
    mode, origin, accounts,backgroundWork,
    setTeamResolver(resolve){teamResolver=resolve;},
    setChannelResolver(resolve){channelResolver=resolve;},
    async reloadWhatsApp(id,env){
      if(!opened.has(id))return;
      const context=await opened.get(id);
      context.whatsapp.replace(context.makeWhatsApp(env??{}));
      if(context.whatsapp.status.configured)trackBackground(context.whatsapp.recover().catch(()=>console.error('WhatsApp reply recovery failed.')));
    },
    async disconnectTeamDatabase(id){
      if(opened.has(id))throw new HttpError(409,'This database is already in use; a migration is required to disconnect it.');
      const existing=teamDatabases.get(id);
      if(existing){teamDatabases.delete(id);await existing.database.close();}
    },
    // A closed agency: stop its WhatsApp number and give up its database. Nothing in that database is touched.
    async forgetWorkspace(id){
      await connectingTeams.get(id)?.promise.catch(()=>{});
      const context=await opened.get(id)?.catch(()=>null);
      context?.whatsapp.replace(context.makeWhatsApp({}));
      failedTeams.delete(id);
      await forgetTeam(id);
    },
    async testTeamDatabase(id,connectionString){
      if(!workspaceId.test(id)||!accounts.activeWorkspace(id))throw new HttpError(404,'Workspace not found.');
      await checkDatabaseConnection(checkedURL(connectionString),{insecureLocal:env.SYLON_DATABASE_LOCAL_TEST==='1'}).catch(error=>{throw connectionFailure(error);});
    },
    // Called once the new password has been proved and saved.
    async updateTeamDatabasePassword(id,connectionString){
      await connectingTeams.get(id)?.promise.catch(()=>{});
      const existing=teamDatabases.get(id);
      if(!existing)return; // not open: the next request opens it with the saved connection
      const next=checkedURL(connectionString);
      if(existing.database.healthy){
        existing.database.setPassword(decodeURIComponent(new URL(next).password));
        existing.connectionString=next;
        return;
      }
      await forgetTeam(id);
    },
    // Opens every team so its reminders and deadlines run before anyone signs in. A few at a time, so a team whose
    // database is slow to answer holds up only its own turn.
    async resumeTeams(stopped=()=>false){
      const ids=[...accounts.activeWorkspaceIds?.()??[]];
      const next=async()=>{while(ids.length&&!stopped())await this.get(ids.shift()).catch(()=>{});};
      await Promise.all(Array.from({length:4},next));
    },
    async verifyTeamDatabase(id,connectionString){
      if(!workspaceId.test(id)||!accounts.activeWorkspace(id))throw new HttpError(404,'Workspace not found.');
      connectionString=checkedURL(connectionString);
      const existing=teamDatabases.get(id);
      if(existing){
        if(existing.connectionString!==connectionString)throw new HttpError(409,'This team already has a connected database. A migration is required to change it.');
        if(existing.database.healthy)return {connected:true};
        await forgetTeam(id);
      }
      const logicalRoot=join(root,'workspaces',id);
      const pending=connectingTeams.get(id);
      if(pending){
        if(pending.connectionString!==connectionString)throw new HttpError(409,'A database connection is already being checked for this team.');
        return pending.promise;
      }
      const promise=(async()=>{
       // Only the server holding the platform database gets here, so a lease still held belongs to the instance this one
       // replaced, or to a connection of ours that dropped. Either way it is taken over after a moment.
       const database=await initializeDatabase({directory:logicalRoot,connectionString,namespace:'team_'+id.replaceAll('-',''),team:true,
        leaseWaitMilliseconds:10_000,takeoverAfterMilliseconds:1_000,insecureLocal:env.SYLON_DATABASE_LOCAL_TEST==='1'});
       try{
        // The check writes, which a full database refuses; it opened because its records can be read.
        if(!database.openedFull){
        const name='connection-check';
        await database.query('INSERT INTO sylon_private.state(namespace,name,value) VALUES($1,$2,$3::jsonb) ON CONFLICT(namespace,name) DO UPDATE SET value=EXCLUDED.value',[database.namespace,name,JSON.stringify({verified:true})]);
        const check=await database.query('SELECT value FROM sylon_private.state WHERE namespace=$1 AND name=$2',[database.namespace,name]);
        if(check.rows[0]?.value?.verified!==true)throw new Error('Database verification failed.');
        await database.query('DELETE FROM sylon_private.state WHERE namespace=$1 AND name=$2',[database.namespace,name]);
        }
        // The agency may have closed while its database was being opened.
        if(!accounts.activeWorkspace(id))throw new HttpError(404,'Workspace not found.');
        teamDatabases.set(id,{database,connectionString});failedTeams.delete(id);
        return {connected:true};
       }catch(error){await database.close();throw error;}
      })().catch(error=>{throw connectionFailure(error);});
      connectingTeams.set(id,{connectionString,promise});
      try{return await promise;}finally{connectingTeams.delete(id);}
    },
    async get(id) {
      if (!workspaceId.test(id) || !accounts.activeWorkspace(id)) return undefined;
      if(env.SYLON_TEAM_ONBOARDING==='1'){
        const config=await teamResolver?.(id);
        if(!config?.connectionString)throw new HttpError(409,'The team owner needs to finish connecting this workspace.');
        // Members see this too. The owner is told what is wrong on the reconnect screen.
        const failed=failedTeams.get(id);
        if(failed?.connectionString===config.connectionString&&Date.now()<failed.until)throw teamDatabaseUnavailable();
        await this.verifyTeamDatabase(id,config.connectionString).catch(error=>{
          if(!error.database)throw error;
          failedTeams.set(id,{connectionString:config.connectionString,until:Date.now()+retryAfterMilliseconds});
          throw teamDatabaseUnavailable();
        });
      }
      if (!opened.has(id)) {
        // Nobody reads a team before its overdue decisions have been made (onContext).
        const context = workspaceContext(join(root, 'workspaces', id), {
          demo: false, pilot: true, env: connections.get(id) ?? channelResolver?.(id) ?? {}, brainEnv,whatsappFactory,trackBackground,localPolicy:env.SYLON_TEAM_ONBOARDING==='1',
          ...(env.SYLON_TEAM_ONBOARDING==='1'?{hostedEnv:{SYLON_SECRET_KEY:env.SYLON_SECRET_KEY}}:{}), active: () => accounts.activeWorkspace(id)
        }).then(async value => { await onContext(id, value); return value; });
        opened.set(id, context);
        context.catch(() => opened.delete(id));
      }
      return opened.get(id);
    },
    webhook(id) {
      return connections.has(id) || channelResolver?.(id) ? this.get(id) : undefined;
    },
    leadContexts() {
      return [...opened].filter(([id]) => accounts.activeWorkspace(id));
    }
  };
  const directories = await readdir(join(root, 'workspaces'), { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const existing = directories.filter(entry => entry.isDirectory()).map(entry => entry.name);
  const database=databaseStorage(directory)?.database;
  if(database){
    // Hosted folders are not kept between deploys: find teams from their stored records (record layout, or an
    // earlier version's single row that has not been opened since).
    const result=await database.query(`SELECT name FROM sylon_private.store_meta WHERE namespace=$1 AND name LIKE $2
      UNION SELECT name FROM sylon_private.state WHERE namespace=$1 AND name LIKE $2`,[database.namespace,'pilot/workspaces/%/workspace']);
    for(const row of result.rows){const id=row.name.split('/')[2];if(workspaceId.test(id)&&!existing.includes(id))existing.push(id);}
  }
  const local=sqliteStorage(join(root,'workspaces'));
  if(local){
    const prefix=local.prefix?local.prefix+'/':'';
    for(const row of local.database.db.prepare('SELECT name FROM store_meta WHERE name LIKE ?').all(prefix+'%/workspace')){
      const id=row.name.slice(prefix.length).split('/')[0];if(workspaceId.test(id)&&!existing.includes(id))existing.push(id);
    }
  }
  if(env.SYLON_TEAM_ONBOARDING==='1')return workspaces;
  for (const id of connections.keys()) await workspaces.get(id);
  for (const id of existing) {
    if (connections.has(id)) continue;
    await workspaces.get(id)?.catch(error => console.error('Could not open a workspace for lead deadlines.', error.code ?? error.name));
  }
  return workspaces;
}
