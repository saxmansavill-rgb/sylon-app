// A very small driver for headless Chrome over its debugging pipe, with no dependencies. It always uses a
// throwaway profile, so it never touches your own tabs or sign-ins. Set CHROME to use another Chrome binary.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const candidates = [
  process.env.CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium'
];

export async function openChrome() {
  const binary = candidates.find(path => path && existsSync(path));
  if (!binary) throw new Error('Google Chrome was not found. Set CHROME to its path.');
  const profile = await mkdtemp(join(tmpdir(), 'sylon-shots-'));
  const chrome = spawn(binary, ['--headless=new', '--remote-debugging-pipe', '--user-data-dir=' + profile,
    '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--force-color-profile=srgb',
    '--font-render-hinting=none', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const waiting = new Map(), listeners = new Set();
  let next = 0, buffer = '';
  chrome.stdio[4].setEncoding('utf8');
  chrome.stdio[4].on('data', chunk => {
    buffer += chunk;
    const parts = buffer.split('\0');
    buffer = parts.pop();
    for (const part of parts) {
      const message = JSON.parse(part);
      if (!message.id) { for (const listener of listeners) listener(message); continue; }
      const call = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) call?.reject(new Error(message.error.message));
      else call?.resolve(message.result);
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++next;
    waiting.set(id, { resolve, reject });
    chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  });

  async function page({ width, height, scale = 1, mobile = false, reducedMotion = false, script = true }) {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const call = (method, params) => send(method, params, sessionId);
    const on = handler => {
      const listener = message => { if (message.sessionId === sessionId) handler(message.method, message.params); };
      listeners.add(listener);
      return () => listeners.delete(listener);
    };
    await call('Page.enable');
    await call('Runtime.enable');
    await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile });
    if (mobile) await call('Emulation.setTouchEmulationEnabled', { enabled: true });
    if (reducedMotion) await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    if (!script) await call('Emulation.setScriptExecutionDisabled', { value: true });
    const evaluate = async expression => {
      const { result, exceptionDetails } = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    };
    const goto = async url => {
      const loaded = new Promise(resolve => { const off = on(method => { if (method === 'Page.loadEventFired') { off(); resolve(); } }); });
      const { errorText } = await call('Page.navigate', { url });
      if (errorText) throw new Error(url + ': ' + errorText);
      await loaded;
    };
    const shot = async ({ clip, format = 'png', quality, beyond = false } = {}) => {
      const { data } = await call('Page.captureScreenshot', {
        format, quality, captureBeyondViewport: beyond, clip: clip && { scale: 1, ...clip }
      });
      return Buffer.from(data, 'base64');
    };
    return { call, on, evaluate, goto, shot, close: () => send('Target.closeTarget', { targetId }) };
  }

  async function close() {
    const exited = new Promise(resolve => chrome.once('exit', resolve));
    send('Browser.close').catch(() => {});
    const timer = setTimeout(() => chrome.kill(), 5000);
    await exited;
    clearTimeout(timer);
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  return { page, close };
}

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
