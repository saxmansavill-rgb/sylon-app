import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { HttpError } from './listing-details.mjs';

export const secretToken = () => randomBytes(32).toString('base64url');
export const tokenHash = value => createHash('sha256').update(value).digest('hex');
export const validToken = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);

export function secretBox(secret) {
  const key = typeof secret === 'string' && secret.length >= 32
    ? createHash('sha256').update('sylon-onboarding-v1\0' + secret).digest() : null;
  return {
    ready: Boolean(key),
    seal(value, scope) {
      if (!key) throw new HttpError(503, 'The server needs its private storage key before setup can continue.');
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(scope));
      return { v: 1, iv: iv.toString('base64'), tag: null,
        data: Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]).toString('base64'),
        ...{ tag: cipher.getAuthTag().toString('base64') } };
    },
    open(value, scope) {
      try {
        if (!key || value?.v !== 1) throw new Error();
        const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(value.iv, 'base64'));
        decipher.setAAD(Buffer.from(scope));
        decipher.setAuthTag(Buffer.from(value.tag, 'base64'));
        return Buffer.concat([decipher.update(Buffer.from(value.data, 'base64')), decipher.final()]).toString('utf8');
      } catch { throw new HttpError(503, 'The saved connection cannot be unlocked. Ask the workspace owner to reconnect it.'); }
    }
  };
}
