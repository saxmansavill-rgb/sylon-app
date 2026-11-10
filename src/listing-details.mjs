export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function listingDetails(data, previous = {}) {
  const details = {};
  for (const key of ['description', 'bedrooms', 'bathrooms', 'sizeM2', 'property24Url']) {
    const value = data[key] === undefined ? previous[key] ?? null : data[key];
    if (value === null) { details[key] = null; continue; }
    if (key === 'description' || key === 'property24Url') {
      const max = key === 'description' ? 10000 : 2048;
      if (typeof value !== 'string' || value.length > max) throw new HttpError(400, `${key} must be text of at most ${max} characters.`);
      details[key] = value.trim() || null;
      if (key === 'property24Url' && details[key]) {
        let url;
        try { url = new URL(details[key]); } catch { throw new HttpError(400, 'Enter a valid Property24 HTTPS link.'); }
        if (url.protocol !== 'https:' || !['property24.com', 'www.property24.com'].includes(url.hostname) || url.username || url.password || url.port) {
          throw new HttpError(400, 'Enter a valid Property24 HTTPS link.');
        }
        details[key] = url.href;
      }
    } else {
      const max = key === 'sizeM2' ? 1000000000 : 100;
      const step = key === 'bedrooms' ? 1 : key === 'bathrooms' ? 0.5 : 0.01;
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max ||
          (key === 'sizeM2' && value === 0) || Math.abs(value / step - Math.round(value / step)) > 0.00001) {
        throw new HttpError(400, `${key} must be a number ${key === 'sizeM2' ? 'above 0' : 'from 0'} to ${max}, in steps of ${step}.`);
      }
      details[key] = value;
    }
  }
  return details;
}

export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
export const MAX_LISTING_BODY_BYTES = 4 * Math.ceil(MAX_PHOTO_BYTES / 3) + 65536;

export function decodePhoto(photo) {
  if (!photo || typeof photo !== 'object' || Array.isArray(photo) ||
      typeof photo.dataBase64 !== 'string' || typeof photo.contentType !== 'string') {
    throw new HttpError(400, 'Photo must contain contentType and dataBase64.');
  }
  const encoded = photo.dataBase64;
  if (encoded.length > 4 * Math.ceil(MAX_PHOTO_BYTES / 3)) throw new HttpError(413, 'Photo must be at most 5 MiB.');
  if (!encoded || encoded.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) throw new HttpError(400, 'Photo must use plain base64 encoding.');
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.toString('base64') !== encoded) throw new HttpError(400, 'Photo contains invalid base64.');
  if (bytes.length > MAX_PHOTO_BYTES) throw new HttpError(413, 'Photo must be at most 5 MiB.');
  const signatures = {
    'image/png': bytes.length >= 33 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) && bytes.toString('ascii', 12, 16) === 'IHDR',
    'image/jpeg': bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 && bytes.at(-2) === 255 && bytes.at(-1) === 217,
    'image/webp': bytes.length >= 20 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' && bytes.readUInt32LE(4) + 8 === bytes.length && ['VP8 ', 'VP8L', 'VP8X'].includes(bytes.toString('ascii', 12, 16)),
    'image/gif': bytes.length >= 14 && ['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6)) && bytes.at(-1) === 59
  };
  if (!Object.hasOwn(signatures, photo.contentType) || !signatures[photo.contentType]) {
    throw new HttpError(415, 'Upload a PNG, JPEG, WebP or GIF with a matching image content type.');
  }
  return bytes;
}
