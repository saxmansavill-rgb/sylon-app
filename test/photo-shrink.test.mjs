// What leaves the computer for a listing photo: no location or camera details, and still the right way up.
// Resizing needs a real browser and is not covered here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanPhoto, photoType, preparePhoto } from '../public/photo-shrink.js';

const bytes = (...parts) => Buffer.concat(parts.map(part => Buffer.from(part, 'latin1')));
const segment = (marker, body) => bytes(Buffer.from([0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255]), body);
const exif = (orientation, extra = '') => bytes('Exif\0\0', Buffer.from([0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0]), extra);
const scan = bytes(segment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])), Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56]));
const jpeg = (orientation, ...more) => bytes(Buffer.from([0xff, 0xd8]), segment(0xe0, 'JFIF\0'), segment(0xe1, exif(orientation, 'GPS-SECRET')),
  segment(0xe1, 'http://ns.adobe.com/xap/1.0/\0XMP-SECRET'), segment(0xed, 'IPTC-SECRET'), segment(0xfe, 'COMMENT-SECRET'),
  segment(0xe2, 'MPF\0MPF-SECRET'), segment(0xe2, 'ICC_PROFILE\0keep'), segment(0xee, 'Adobe'), ...more, scan, Buffer.from([0xff, 0xd9]), 'APPENDED-SECRET');

test('a JPEG loses location, camera and appended details but keeps its picture data and colour profile', () => {
  const clean = Buffer.from(cleanPhoto(jpeg(1)).bytes);
  assert.equal(clean.includes('SECRET'), false);
  assert.equal(clean.includes('Exif'), false);
  for (const kept of ['JFIF', 'ICC_PROFILE', 'Adobe']) assert.ok(clean.includes(kept), kept);
  assert.ok(clean.includes(scan));
  assert.deepEqual(clean.subarray(-2), Buffer.from([0xff, 0xd9]));
});

test('a JPEG the camera held sideways still says so, and nothing else', () => {
  const clean = cleanPhoto(jpeg(6));
  assert.equal(clean.orientation, 6);
  assert.equal(Buffer.from(clean.bytes).includes('SECRET'), false);
  assert.equal(cleanPhoto(Buffer.from(clean.bytes)).orientation, 6);
});

test('PNG and WebP lose their private chunks and animation is noticed', () => {
  const chunk = (type, body) => { const out = Buffer.alloc(body.length + 12); out.writeUInt32BE(body.length); out.write(type, 4); Buffer.from(body).copy(out, 8); return out; };
  const png = bytes('\x89PNG\r\n\x1a\n', chunk('IHDR', '0123456789012'), chunk('eXIf', exif(1, 'SECRET').subarray(6)), chunk('tEXt', 'SECRET'), chunk('acTL', '12345678'), chunk('IDAT', 'x'), chunk('IEND', ''));
  const cleanPng = cleanPhoto(png);
  assert.equal(photoType(png), 'image/png');
  assert.equal(Buffer.from(cleanPng.bytes).includes('SECRET'), false);
  assert.equal(cleanPng.animated, true);

  const riff = (type, body) => { const out = Buffer.alloc(8 + body.length + (body.length % 2)); out.write(type); out.writeUInt32LE(body.length, 4); Buffer.from(body, 'latin1').copy(out, 8); return out; };
  const inside = bytes('WEBP', riff('VP8X', '\x0c\0\0\0\0\0\0\0\0\0'), riff('VP8 ', 'picture'), riff('EXIF', 'SECRET-location'), riff('XMP ', 'SECRET'));
  const webp = riff('RIFF', inside.toString('latin1'));
  const clean = Buffer.from(cleanPhoto(webp).bytes);
  assert.equal(clean.includes('SECRET'), false);
  assert.equal(clean.readUInt32LE(4), clean.length - 8);
  assert.equal(clean[20], 0);
});

test('types come from the bytes, and broken files give nothing rather than throwing', () => {
  assert.equal(photoType(bytes('\0\0\0\x18ftypheic')), 'image/heic');
  assert.equal(photoType(bytes('%PDF-1.7')), '');
  for (const broken of [bytes('\xff\xd8\xff\xe1\xff\xff'), bytes('\xff\xd8\xff\xe1\0\0'), bytes('\x89PNG\r\n\x1a\n\xff\xff\xff\xffIHDRxxxx'), bytes('RIFF\0\0\0\0WEBPVP8 \xff\xff\xff\x7f')]) {
    assert.equal(cleanPhoto(broken), null);
  }
});

test('a file that is not a photo, is empty or is far too large is refused in words', async () => {
  const file = (content, type) => new File([content], 'x.jpg', { type });
  await assert.rejects(preparePhoto(file('%PDF-1.7', 'application/pdf')), /Choose a photo/);
  await assert.rejects(preparePhoto(file('', 'image/jpeg')), /up to 40 MB/);
  await assert.rejects(preparePhoto({ size: 41 * 1024 * 1024 }), /up to 40 MB/);
});
