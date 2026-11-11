import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createBrain } from '../src/brain.mjs';

const data = new URL('../.data/pilot-preview/', import.meta.url);
let responseStatus;

async function connect() {
  let input = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) input += chunk;
  const key = input.trim();
  if (!/^sk-[\w-]{12,1000}$/.test(key)) throw new Error('invalid-key');
  const workspace = {
    listings: [],
    whatsappThreads: [{
      id: 'fictional-viewing', contact: 'Sample Buyer', brainAccess: 'approved',
      messages: [{ direction: 'incoming', type: 'text', at: new Date().toISOString(),
        text: 'Can I view the property at 2 pm on Thursday?' }]
    }]
  };
  const brain = createBrain({
    store: { snapshot: () => workspace, update: async change => change(workspace) },
    env: { OPENAI_API_KEY: key },
    fetchResponse: async (url, options) => {
      const response = await fetch(url, options);
      responseStatus = response.status;
      return response;
    }
  });
  const result = await brain.answer('When did Sample Buyer ask to view the property?');
  if (result.sources[0]?.threadId !== 'fictional-viewing') throw new Error('unexpected-answer');

  await mkdir(data, { recursive: true, mode: 0o700 });
  const temporary = new URL(`openai-api-key.${randomUUID()}.tmp`, data);
  try {
    await writeFile(temporary, key + '\n', { mode: 0o600, flag: 'wx' });
    await rename(temporary, new URL('openai-api-key', data));
  } finally {
    await rm(temporary, { force: true });
  }
  const [usage] = brain.usage().days;
  console.log(`OpenAI answered the test enquiry with ${brain.model}. It used ${usage.inputTokens} input and ${usage.outputTokens} output tokens.`);
}

try {
  await connect();
} catch (error) {
  const statusMessage = {
    401: 'OpenAI rejected the API key. Check the key and try again.',
    403: 'This OpenAI project cannot make the test request. Check the key permissions.',
    404: 'This OpenAI project could not access the configured model.',
    429: 'OpenAI limited the request. Check the project’s API billing and limits.'
  };
  console.error(error.message === 'invalid-key' ? 'Paste a valid OpenAI project API key.' :
    error.message === 'unexpected-answer' ? 'OpenAI replied, but the answer did not cite the sample chat. The key was not saved.' :
    statusMessage[responseStatus] ?? 'Sylon could not complete setup. Check the connection and local file permissions.');
  process.exitCode = 1;
}
