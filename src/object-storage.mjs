// Hosted files (listing photos and deal PDFs) can live in a private Supabase Storage bucket instead of the
// database. The server uploads and deletes with the project's secret key and gives browsers short-lived signed
// links, so file bytes no longer pass through Postgres or this server. Set all three to turn it on:
//   SYLON_FILE_STORAGE_URL    https://<project>.supabase.co
//   SYLON_FILE_STORAGE_KEY    the project's secret (service_role) key — server-side only
//   SYLON_FILE_STORAGE_BUCKET a private bucket name (default sylon-files; created private if missing)
// Only files of the platform database (DATABASE_URL) use it. Teams with their own connected database keep their
// files there, and files saved before storage was turned on are still read from the database.

const linkSeconds = 3600;
const reuseSeconds = 3000;

function notFound(message = 'Attachment not found.') {
  return Object.assign(new Error(message), { code: 'ENOENT' });
}

export function fileStorageSettings(env = process.env) {
  const url = env.SYLON_FILE_STORAGE_URL?.trim();
  const key = env.SYLON_FILE_STORAGE_KEY?.trim();
  const bucket = env.SYLON_FILE_STORAGE_BUCKET?.trim() || 'sylon-files';
  if (!url && !key) return null;
  if (!url || !key) throw new Error('Set both SYLON_FILE_STORAGE_URL and SYLON_FILE_STORAGE_KEY, or neither.');
  let origin;
  try { origin = new URL(url); } catch { throw new Error('SYLON_FILE_STORAGE_URL must be the Supabase project URL.'); }
  const local = env.SYLON_DATABASE_LOCAL_TEST === '1' && origin.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(origin.hostname);
  if ((origin.protocol !== 'https:' && !local) || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) {
    throw new Error('SYLON_FILE_STORAGE_URL must be the Supabase project URL, such as https://PROJECT.supabase.co.');
  }
  if (!/^[a-z0-9][a-z0-9._-]{1,62}$/.test(bucket)) throw new Error('SYLON_FILE_STORAGE_BUCKET must be a bucket name of lower-case letters, digits, dots, dashes or underscores.');
  if (key.length < 20) throw new Error('SYLON_FILE_STORAGE_KEY must be the project secret (service_role) key.');
  return { origin: origin.origin, key, bucket };
}

// A client for one bucket of the Supabase Storage REST API.
export function supabaseFileStorage({ origin, key, bucket }, { fetch = globalThis.fetch, now = () => Date.now() } = {}) {
  const api = path => origin + '/storage/v1/' + path;
  const objectPath = name => name.split('/').map(encodeURIComponent).join('/');
  const headers = (extra = {}) => ({ Authorization: 'Bearer ' + key, apikey: key, ...extra });
  const links = new Map(); // name -> { url, until }

  async function failure(response, action) {
    const body = await response.text().catch(() => '');
    let detail = {};
    try { detail = JSON.parse(body); } catch {}
    const missing = response.status === 404 || String(detail.statusCode) === '404' || /not.?found/i.test(String(detail.error ?? ''));
    if (missing) return notFound();
    return new Error('File storage could not ' + action + ' (' + response.status + ').');
  }

  return {
    origin, bucket,
    // Checks the bucket exists and is private, creating it (private) when missing.
    async prepare() {
      const response = await fetch(api('bucket/' + encodeURIComponent(bucket)), { headers: headers() });
      if (response.ok) {
        const found = await response.json();
        if (found.public) throw new Error('The file storage bucket ' + bucket + ' is public. Make it private before storing files there.');
        return;
      }
      const error = await failure(response, 'read the bucket');
      if (error.code !== 'ENOENT') throw error;
      const created = await fetch(api('bucket'), { method: 'POST', headers: headers({ 'Content-Type': 'application/json' }), body: JSON.stringify({ id: bucket, name: bucket, public: false }) });
      if (!created.ok) throw await failure(created, 'create the bucket');
    },
    async put(name, bytes, contentType) {
      const response = await fetch(api('object/' + bucket + '/' + objectPath(name)), {
        method: 'POST', headers: headers({ 'Content-Type': contentType, 'x-upsert': 'false', 'Cache-Control': 'max-age=3600' }), body: bytes
      });
      if (!response.ok) throw await failure(response, 'save the file');
    },
    async get(name) {
      const response = await fetch(api('object/' + bucket + '/' + objectPath(name)), { headers: headers() });
      if (!response.ok) throw await failure(response, 'read the file');
      return Buffer.from(await response.arrayBuffer());
    },
    // Every object in the bucket under prefix (folders are walked), as [{ name, size }]. Used by backups.
    async list(prefix = '') {
      const found = [];
      const walk = async folder => {
        for (let offset = 0; ; offset += 1000) {
          const response = await fetch(api('object/list/' + encodeURIComponent(bucket)), { method: 'POST', headers: headers({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ prefix: folder, limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } }) });
          if (!response.ok) throw await failure(response, 'list files');
          const entries = await response.json();
          for (const entry of entries) {
            const name = (folder ? folder + '/' : '') + entry.name;
            if (entry.id === null || entry.id === undefined) await walk(name);
            else if (entry.name !== '.emptyFolderPlaceholder') found.push({ name, size: Number(entry.metadata?.size ?? 0) });
          }
          if (entries.length < 1000) break;
        }
      };
      await walk(prefix.endsWith('/') ? prefix.slice(0, -1) : prefix);
      return found;
    },
    async remove(name) {
      for (const cached of links.keys()) if (cached.startsWith(name + '\n')) links.delete(cached);
      const response = await fetch(api('object/' + bucket), {
        method: 'DELETE', headers: headers({ 'Content-Type': 'application/json' }), body: JSON.stringify({ prefixes: [name] })
      });
      if (!response.ok) { const error = await failure(response, 'delete the file'); if (error.code !== 'ENOENT') throw error; }
    },
    // A link that works for an hour; reused for 50 minutes. Throws ENOENT when the object is not in the bucket.
    async link(name, { download } = {}) {
      const cacheKey = name + '\n' + (download ?? '');
      const known = links.get(cacheKey);
      if (known && known.until > now()) return known.url;
      const response = await fetch(api('object/sign/' + bucket + '/' + objectPath(name)), {
        method: 'POST', headers: headers({ 'Content-Type': 'application/json' }), body: JSON.stringify({ expiresIn: linkSeconds })
      });
      if (!response.ok) throw await failure(response, 'sign a file link');
      const { signedURL } = await response.json();
      if (typeof signedURL !== 'string' || !signedURL.startsWith('/')) throw new Error('File storage returned an unexpected link.');
      const url = new URL(origin + '/storage/v1' + signedURL);
      if (url.origin !== origin) throw new Error('File storage returned an unexpected link.');
      if (download) url.searchParams.set('download', download);
      if (links.size > 5000) links.clear();
      links.set(cacheKey, { url: url.href, until: now() + reuseSeconds * 1000 });
      return url.href;
    }
  };
}
