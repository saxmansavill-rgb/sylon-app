import test from 'node:test';
import assert from 'node:assert/strict';
import {diagnosticLocation} from '../scripts/bootstrap-diagnostics.mjs';

test('bootstrap diagnostics retain local readiness signals without URL secrets',()=>{
 assert.deepEqual(diagnosticLocation('sylon://workspace/?launch'),{kind:'local-workspace',path:'/',launch:true});
 assert.deepEqual(diagnosticLocation('sylon://workspace/?token=fixture-secret#private'),{kind:'local-workspace',path:'/',launch:false});
 assert.deepEqual(diagnosticLocation('sylon://workspace/api/desktop/status'),{kind:'local-workspace',path:'/api/desktop/status',launch:false});
});

test('bootstrap diagnostics omit connected credentials, hosts and queries and bundle directory paths',()=>{
 assert.deepEqual(diagnosticLocation('https://user:fixture-secret@fixture.example/?token=fixture-secret'),{kind:'connected-https',root:true});
 assert.deepEqual(diagnosticLocation('file:///C:/Users/Fixture/Installed/resources/app.asar/desktop/offline.html'),{kind:'bundled-file',name:'offline.html'});
 assert.deepEqual(diagnosticLocation('invalid'),{kind:'invalid'});
});
