// Makes a listing photo smaller before it is uploaded and leaves out location and camera details. Only listing
// photos come through here: documents and ID copies are sent exactly as they are.
export const maxOriginalBytes = 40 * 1024 * 1024;
const maxSentBytes = 5 * 1024 * 1024; // the server's own limit for a listing photo
export const longSide = 1600;
export const targetBytes = 400 * 1024;
const attempts = [[longSide, 0.85], [longSide, 0.75], [longSide, 0.65], [1280, 0.7]];
const extensions = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };

const ascii = (bytes, start, length) => String.fromCharCode(...bytes.subarray(start, start + length));
const join = parts => {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
};

// The type comes from the bytes, never from the file name.
export function photoType(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (ascii(bytes, 1, 3) === 'PNG' && bytes[0] === 0x89) return 'image/png';
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return 'image/webp';
  if (ascii(bytes, 0, 4) === 'GIF8') return 'image/gif';
  if (ascii(bytes, 4, 4) === 'ftyp' && /^(hei[cxms]|hev[cx]|mif1|msf1)/.test(ascii(bytes, 8, 4))) return 'image/heic';
  return '';
}

// Which way up the camera held it (1 to 8), from a block of EXIF data.
function orientationIn(exif) {
  const start = ascii(exif, 0, 4) === 'Exif' ? 6 : 0;
  const view = new DataView(exif.buffer, exif.byteOffset + start, exif.length - start);
  try {
    const little = view.getUint16(0) === 0x4949;
    const directory = view.getUint32(4, little);
    for (let index = 0; index < view.getUint16(directory, little); index++) {
      const entry = directory + 2 + index * 12;
      if (view.getUint16(entry, little) !== 0x0112) continue;
      const value = view.getUint16(entry + 8, little);
      return value >= 1 && value <= 8 ? value : 1;
    }
  } catch { return 1; }
  return 1;
}

// An EXIF block that says which way up and nothing else.
const orientationOnly = value => Uint8Array.of(0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0,
  0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, value, 0, 0, 0, 0, 0, 0);

// The same picture, byte for byte, without EXIF (location), XMP, IPTC, comments or anything appended after it.
function cleanJpeg(bytes) {
  const parts = [bytes.subarray(0, 2)];
  let orientation = 1;
  let at = 2;
  while (at + 1 < bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1];
    if (marker === 0xff) { at += 1; continue; }
    if (marker === 0xd9) { parts.push(bytes.subarray(at, at + 2)); break; }
    const length = (bytes[at + 2] << 8) + bytes[at + 3];
    let end = at + 2 + length;
    if (!(length >= 2) || end > bytes.length) return null;
    const body = bytes.subarray(at + 4, end);
    // The picture data after a scan header runs until the next real marker.
    if (marker === 0xda) while (end < bytes.length && !(bytes[end] === 0xff && bytes[end + 1] !== 0 && (bytes[end + 1] < 0xd0 || bytes[end + 1] > 0xd7))) end++;
    if (marker === 0xe1 && ascii(body, 0, 4) === 'Exif') orientation = orientationIn(body);
    // Kept: the header (E0), the colour profile (E2) and Adobe's colour transform (EE).
    const extra = marker === 0xfe || (marker >= 0xe1 && marker <= 0xef && marker !== 0xee &&
      !(marker === 0xe2 && ascii(body, 0, 11) === 'ICC_PROFILE'));
    if (!extra) parts.push(bytes.subarray(at, end));
    at = end;
  }
  if (orientation !== 1) parts.splice(parts[1]?.[1] === 0xe0 ? 2 : 1, 0, orientationOnly(orientation));
  return { bytes: join(parts), orientation, animated: false };
}

function cleanPng(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const parts = [bytes.subarray(0, 8)];
  let orientation = 1, animated = false;
  for (let at = 8; at + 12 <= bytes.length;) {
    const end = at + 12 + view.getUint32(at);
    if (end > bytes.length) return null;
    const type = ascii(bytes, at + 4, 4);
    if (type === 'eXIf') orientation = orientationIn(bytes.subarray(at + 8, end - 4));
    if (type === 'acTL') animated = true;
    if (!['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME'].includes(type)) parts.push(bytes.subarray(at, end));
    if (type === 'IEND') break;
    at = end;
  }
  return { bytes: join(parts), orientation, animated };
}

function cleanWebp(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const parts = [bytes.slice(0, 12)];
  let orientation = 1, animated = false;
  for (let at = 12; at + 8 <= bytes.length;) {
    const size = view.getUint32(at + 4, true);
    const end = at + 8 + size + (size % 2);
    if (at + 8 + size > bytes.length) return null;
    const type = ascii(bytes, at, 4);
    if (type === 'EXIF') orientation = orientationIn(bytes.subarray(at + 8, at + 8 + size));
    else if (type !== 'XMP ') {
      const chunk = bytes.slice(at, end);
      if (type === 'VP8X') {
        animated = Boolean(chunk[8] & 0x02);
        chunk[8] &= ~0x0c; // no EXIF or XMP follows any more
      }
      parts.push(chunk);
    }
    at = end;
  }
  const out = join(parts);
  new DataView(out.buffer).setUint32(4, out.length - 8, true);
  return { bytes: out, orientation, animated };
}

// { bytes, orientation, animated } without the private details, or null when the file is not put together properly.
export function cleanPhoto(bytes, type = photoType(bytes)) {
  const clean = { 'image/jpeg': cleanJpeg, 'image/png': cleanPng, 'image/webp': cleanWebp }[type];
  try { return clean?.(bytes) ?? null; } catch { return null; }
}

const cannotRead = type => new Error(type === 'image/heic'
  ? 'This browser cannot read HEIC photos. Save or export it as a JPEG and choose that. On an iPhone, set Camera, Formats to Most Compatible.'
  : 'This photo could not be read. Choose a JPEG, PNG or WebP.');

async function encode(bitmap, side, quality) {
  const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d');
  // JPEG has no see-through parts.
  context.fillStyle = 'white';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
  canvas.width = canvas.height = 0; // Safari holds on to large canvases
  if (!blob) throw cannotRead('');
  return blob;
}

// The File to upload. Throws an Error with words for the person when it cannot be used.
export async function preparePhoto(file) {
  if (!file.size || file.size > maxOriginalBytes) throw new Error('Choose a photo up to 40 MB.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = photoType(bytes);
  if (!type && !/^image\//.test(file.type)) throw new Error('Choose a photo: a JPEG, PNG, WebP or GIF.');
  const clean = cleanPhoto(bytes, type);
  const named = (content, kind) => new File([content], file.name.replace(/\.[^.]*$/, '') + '.' + extensions[kind], { type: kind });

  // Moving pictures would lose their movement, so they stay as they are.
  if (type === 'image/gif' || clean?.animated) {
    const content = clean?.bytes ?? bytes;
    if (content.length > maxSentBytes) throw new Error('This moving picture is over 5 MB. Choose a smaller one or a still photo.');
    return named(content, type);
  }

  let bitmap;
  try { bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch { throw cannotRead(type || (/hei[cf]/i.test(file.type + file.name) ? 'image/heic' : '')); }
  try {
    const small = Math.max(bitmap.width, bitmap.height) <= longSide;
    if (clean && small && clean.bytes.length <= targetBytes) return named(clean.bytes, type);
    let blob;
    for (const [side, quality] of attempts) {
      blob = await encode(bitmap, side, quality);
      if (blob.size <= targetBytes) break;
    }
    // Never make a photo that already fits any bigger.
    if (clean && small && clean.bytes.length <= Math.min(blob.size, maxSentBytes)) return named(clean.bytes, type);
    if (blob.size > maxSentBytes) throw new Error('This photo is still too large after shrinking. Choose another.');
    return named(blob, 'image/jpeg');
  } finally {
    bitmap.close();
  }
}
