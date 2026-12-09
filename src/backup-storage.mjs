import { createHash, createHmac } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { pipeline } from 'node:stream/promises';

// A small S3-compatible client (AWS Signature Version 4) for the backup bucket. Backblaze B2 is the documented
// choice; Cloudflare R2, AWS S3 and Supabase's S3 endpoint speak the same API. Path-style addresses only.
//   SYLON_BACKUP_ENDPOINT  https://s3.<region>.backblazeb2.com
//   SYLON_BACKUP_BUCKET    a private bucket used only for Sylon backups
//   SYLON_BACKUP_KEY_ID / SYLON_BACKUP_SECRET  a key limited to that bucket
//   SYLON_BACKUP_REGION    only when the endpoint does not name it (B2 endpoints do)

const encode = value => encodeURIComponent(value).replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase());
const sha256 = value => createHash('sha256').update(value).digest('hex');
const hmac = (key, value) => createHmac('sha256', key).update(value).digest();
const unescapeXml = value => value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

export function backupStorageSettings(env = process.env) {
  const names = ['SYLON_BACKUP_ENDPOINT', 'SYLON_BACKUP_BUCKET', 'SYLON_BACKUP_KEY_ID', 'SYLON_BACKUP_SECRET', 'SYLON_BACKUP_ENCRYPTION_KEY'];
  const values = names.map(name => env[name]?.trim() ?? '');
  if (values.every(value => !value)) return null;
  const missing = names.filter((name, index) => !values[index]);
  if (missing.length) throw new Error('Backups need all of ' + names.join(', ') + '. Missing: ' + missing.join(', ') + '.');
  const [endpointText, bucket, keyId, secret, encryptionKey] = values;
  let endpoint;
  try { endpoint = new URL(endpointText); } catch { throw new Error('SYLON_BACKUP_ENDPOINT must be the bucket endpoint, such as https://s3.eu-central-003.backblazeb2.com.'); }
  const local = env.SYLON_DATABASE_LOCAL_TEST === '1' && endpoint.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(endpoint.hostname);
  if ((endpoint.protocol !== 'https:' && !local) || endpoint.username || endpoint.password || endpoint.pathname !== '/' || endpoint.search || endpoint.hash) {
    throw new Error('SYLON_BACKUP_ENDPOINT must be the bucket endpoint, such as https://s3.eu-central-003.backblazeb2.com.');
  }
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) throw new Error('SYLON_BACKUP_BUCKET must be a bucket name.');
  if (encryptionKey.length < 32) throw new Error('SYLON_BACKUP_ENCRYPTION_KEY must be at least 32 characters.');
  const region = env.SYLON_BACKUP_REGION?.trim() || endpoint.hostname.match(/^s3\.([a-z0-9-]+)\.backblazeb2\.com$/)?.[1]
    || endpoint.hostname.match(/^s3\.([a-z0-9-]+)\.amazonaws\.com$/)?.[1] || 'us-east-1';
  const keepDays = Number(env.SYLON_BACKUP_KEEP_DAYS || 30);
  if (!Number.isInteger(keepDays) || keepDays < 7 || keepDays > 365) throw new Error('SYLON_BACKUP_KEEP_DAYS must be a whole number of days from 7 to 365.');
  return { endpoint: endpoint.origin, region, bucket, keyId, secret, encryptionKey, keepDays };
}

export function backupStorage({ endpoint, region, bucket, keyId, secret }, { now = () => Date.now() } = {}) {
  const base = new URL(endpoint);
  const send = base.protocol === 'https:' ? httpsRequest : httpRequest;

  function signed(method, key, { query = {}, payloadHash, headers = {} }) {
    const time = new Date(now()).toISOString().replace(/[-:]|\.\d{3}/g, '');
    const day = time.slice(0, 8);
    const path = '/' + bucket + (key === undefined ? '' : '/' + key.split('/').map(encode).join('/'));
    const queryText = Object.keys(query).sort().map(name => encode(name) + '=' + encode(query[name])).join('&');
    const allHeaders = { host: base.host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': time,
      ...Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), String(value)])) };
    const names = Object.keys(allHeaders).sort();
    const canonical = [method, path, queryText, names.map(name => name + ':' + allHeaders[name].trim()).join('\n') + '\n', names.join(';'), payloadHash].join('\n');
    const scope = `${day}/${region}/s3/aws4_request`;
    const signingKey = hmac(hmac(hmac(hmac('AWS4' + secret, day), region), 's3'), 'aws4_request');
    const signature = createHmac('sha256', signingKey).update(['AWS4-HMAC-SHA256', time, scope, sha256(canonical)].join('\n')).digest('hex');
    return { path: path + (queryText ? '?' + queryText : ''), headers: { ...allHeaders,
      authorization: `AWS4-HMAC-SHA256 Credential=${keyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}` } };
  }

  // body: undefined, a Buffer, or { file, size, sha256 } streamed from disk. toFile: stream a 200 response there.
  function call(method, key, { query, body, headers, toFile, okStatuses = [200, 204] } = {}) {
    const payloadHash = body === undefined ? sha256('') : Buffer.isBuffer(body) ? sha256(body) : body.sha256;
    const length = body === undefined ? undefined : Buffer.isBuffer(body) ? body.length : body.size;
    const request = signed(method, key, { query, payloadHash, headers: { ...headers, ...(length === undefined ? {} : { 'content-length': length }) } });
    return new Promise((resolve, reject) => {
      const outgoing = send({ protocol: base.protocol, hostname: base.hostname, port: base.port || undefined, method, path: request.path,
        headers: request.headers, timeout: 120_000 }, async response => {
        try {
          if (toFile && response.statusCode === 200) { await pipeline(response, createWriteStream(toFile)); return resolve({ status: 200 }); }
          const chunks = [];
          for await (const chunk of response) chunks.push(chunk);
          const bytes = Buffer.concat(chunks);
          const text = bytes.toString('utf8');
          if (!okStatuses.includes(response.statusCode)) {
            const code = text.match(/<Code>([^<]+)<\/Code>/)?.[1] ?? '';
            const error = new Error(`Backup storage refused ${method} (${response.statusCode}${code ? ' ' + code : ''}).`);
            if (response.statusCode === 404 || code === 'NoSuchKey') error.code = 'ENOENT';
            return reject(error);
          }
          resolve({ status: response.statusCode, bytes, text });
        } catch (error) { reject(error); }
      });
      outgoing.on('timeout', () => outgoing.destroy(new Error('Backup storage did not answer in time.')));
      outgoing.on('error', reject);
      if (body === undefined) outgoing.end();
      else if (Buffer.isBuffer(body)) outgoing.end(body);
      else pipeline(createReadStream(body.file), outgoing).catch(reject);
    });
  }

  return {
    bucket,
    async putBuffer(key, bytes, contentType = 'application/octet-stream') { await call('PUT', key, { body: bytes, headers: { 'content-type': contentType } }); },
    async putFile(key, file) { await call('PUT', key, { body: file, headers: { 'content-type': 'application/octet-stream' } }); },
    async getBuffer(key) { return (await call('GET', key)).bytes; },
    async getFile(key, file) { await call('GET', key, { toFile: file }); },
    async remove(key) { await call('DELETE', key, { okStatuses: [200, 204, 404] }); },
    // Every object under prefix, as [{ key, size }].
    async list(prefix) {
      const found = [];
      let token;
      do {
        const query = { 'list-type': '2', prefix, 'max-keys': '1000', ...(token ? { 'continuation-token': token } : {}) };
        const { text } = await call('GET', undefined, { query });
        for (const [, entry] of text.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
          found.push({ key: unescapeXml(entry.match(/<Key>([\s\S]*?)<\/Key>/)[1]), size: Number(entry.match(/<Size>(\d+)<\/Size>/)?.[1] ?? 0) });
        }
        token = /<IsTruncated>true<\/IsTruncated>/.test(text) ? unescapeXml(text.match(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/)?.[1] ?? '') : undefined;
      } while (token);
      return found;
    }
  };
}
