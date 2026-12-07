import test from 'node:test';
import assert from 'node:assert/strict';
import {backendOperatingEnvironment} from '../desktop/backend-environment.mjs';

test('Windows backend receives SystemRoot for every Windows environment casing',()=>{
  for(const name of ['SystemRoot','SYSTEMROOT','systemroot','sYsTeMrOoT']){
    assert.deepEqual(backendOperatingEnvironment({platform:'win32',environment:{[name]:'C:\\Windows Root'}}),{SystemRoot:'C:\\Windows Root'});
  }
});

test('backend OS environment excludes credentials and unrelated parent configuration',()=>{
  const environment=Object.freeze({SystemRoot:'C:\\Windows',DATABASE_URL:'fixture-database-secret',OPENAI_API_KEY:'fixture-api-secret',
    GOOGLE_CLIENT_SECRET:'fixture-client-secret',SMTP_PASSWORD:'fixture-mail-secret',NODE_OPTIONS:'fixture-options',
    SYLON_MODE:'pilot',SYLON_DESKTOP_KEY:'fixture-parent-key',PORT:'9999',PATH:'fixture-path',ComSpec:'fixture-shell'});
  assert.deepEqual(backendOperatingEnvironment({platform:'win32',environment}),{SystemRoot:'C:\\Windows'});
});

test('missing or unusable SystemRoot stays absent instead of inventing or stringifying a path',()=>{
  assert.deepEqual(backendOperatingEnvironment({platform:'win32',environment:{WINDIR:'C:\\Windows'}}),{});
  for(const value of [undefined,null,'',' \t ',42]){
    assert.deepEqual(backendOperatingEnvironment({platform:'win32',environment:{systemroot:value}}),{});
  }
});

test('Mac and Linux backend environments remain unchanged',()=>{
  for(const platform of ['darwin','linux']){
    assert.deepEqual(backendOperatingEnvironment({platform,environment:{SystemRoot:'fixture-root',DATABASE_URL:'fixture-secret'}}),{});
  }
});

test('canonical SystemRoot wins over duplicate case variants without changing the parent',()=>{
  const environment=Object.freeze({systemroot:'C:\\Other',SystemRoot:'C:\\Windows',SYSTEMROOT:'C:\\Another'});
  assert.deepEqual(backendOperatingEnvironment({platform:'win32',environment}),{SystemRoot:'C:\\Windows'});
  assert.equal(environment.systemroot,'C:\\Other');
});

test('backend environment uses only own OS variables',()=>{
  const environment=Object.create({SystemRoot:'C:\\Inherited'});
  environment.DATABASE_URL='fixture-secret';
  assert.deepEqual(backendOperatingEnvironment({platform:'win32',environment}),{});
});
