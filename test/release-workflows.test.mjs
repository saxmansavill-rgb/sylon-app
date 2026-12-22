import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import yaml from 'js-yaml';

const workflow = async name => yaml.load(await readFile('.github/workflows/' + name, 'utf8'));
const steps = document => Object.values(document.jobs).flatMap(job => job.steps ?? []);

test('installers are published only by hand, after the tests and both packaged app checks', async () => {
  const release = await workflow('direct-installers.yml');
  assert.deepEqual(Object.keys(release.on), ['workflow_dispatch']);
  assert.equal(release.jobs.tests.uses, './.github/workflows/tests.yml');
  assert.equal(release.jobs.installer.needs, 'tests');
  assert.deepEqual(release.jobs.publish.needs, ['tests', 'installer']);
  assert.match(release.jobs.publish.if, /inputs\.publish_release/);
  assert.doesNotMatch(release.jobs.publish.if, /always\(\)|failure\(\)|cancelled\(\)/);
  const checks = release.jobs.installer.steps.map(step => step.run ?? '').join('\n');
  assert.match(checks, /check-mac-installer\.mjs/);
  assert.match(checks, /packaged-smoke\.mjs/);
});

test('the test workflow covers pull requests, main, staging and releases with read-only access', async () => {
  const tests = await workflow('tests.yml');
  assert.deepEqual(Object.keys(tests.on), ['pull_request', 'push', 'workflow_call']);
  assert.deepEqual(tests.on.push.branches, ['main', 'staging']);
  assert.deepEqual(tests.permissions, { contents: 'read' });
  assert.equal(tests.jobs.postgres.services.postgres.image, 'postgres:17');
  assert.ok(tests.jobs.postgres.env.SYLON_TEST_DATABASE_URL);
  assert.match(tests.jobs.postgres.steps.at(-1).run, /# skipped 0/);
});

test('release and test actions are pinned to commits and their shell steps parse', async () => {
  for (const name of ['direct-installers.yml', 'tests.yml']) {
    for (const step of steps(await workflow(name))) {
      if (step.uses) assert.match(step.uses, /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
      if (step.run && step.shell !== 'pwsh' && process.platform !== 'win32') execFileSync('bash', ['-n'], { input: step.run, stdio: ['pipe', 'pipe', 'pipe'] });
    }
  }
});
