import assert from 'node:assert/strict';
import { test } from 'node:test';
import { feedbackAddress, feedbackText, mailLink, systemName } from '../public/feedback.js';
import { mayOpenExternally } from '../desktop/external-links.mjs';

test('feedback holds only what was typed, the version and the kind of computer', () => {
  const text = feedbackText({ doing: ' Adding a listing ', wish: 'A calendar', extra: 'never sent' }, 'Sylon 2.6.0', 'Mac, desktop app');
  assert.equal(text, 'What were you doing?\nAdding a listing\n\nWhat went wrong or was confusing?\n-\n\nWhat would you love to see?\nA calendar\n\nSylon 2.6.0\nMac, desktop app');
});

test('what someone types cannot add a recipient, a subject or a header', () => {
  const link = new URL(mailLink(feedbackText({ doing: 'x&cc=other@example.test&subject=Other\r\nBcc: other@example.test#?' }, '', 'Mac')));
  assert.equal(link.pathname, feedbackAddress);
  assert.deepEqual([...link.searchParams.keys()], ['subject', 'body']);
  assert.equal(link.searchParams.get('subject'), 'Sylon feedback');
  assert.ok(mayOpenExternally(link), 'the desktop app hands it to the email app');
});

test('the kind of computer is named plainly', () => {
  assert.equal(systemName('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', false), 'iPhone or iPad, web browser');
  assert.equal(systemName('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', true), 'Windows, desktop app');
  assert.equal(systemName('Mozilla/5.0 (Linux; Android 15)', false), 'Android, web browser');
});
