import {spawn} from 'node:child_process';
import {checkServer} from '../desktop/connection.mjs';

const platform=process.argv[2]||process.platform;
const origin=process.env.SYLON_SERVICE_ORIGIN;
if(!origin)throw new Error('Set the live public SYLON_SERVICE_ORIGIN before building an agent installer.');
const verified=await checkServer(origin);
const response=await fetch(verified.origin+'/api/server',{redirect:'error',signal:AbortSignal.timeout(65_000)});
const server=await response.json();
if(!server.features?.managedOnboarding)throw new Error('The service must provide account and team onboarding before producing an agent installer.');
const auth=await(await fetch(verified.origin+'/api/auth/config',{redirect:'error',signal:AbortSignal.timeout(65_000)})).json();
if(!auth.registration&&!auth.google)throw new Error('Configure verified-email registration or Google sign-in before producing an agent installer.');
// electron-builder.pilot.cjs adds the public update feed and the service origin.
const args=['node_modules/electron-builder/cli.js','--config','electron-builder.pilot.cjs',platform==='darwin'?'--mac':'--win',platform==='darwin'?'dmg':'nsis','--publish','never'];
if(platform==='darwin')args.push('--universal');
else if(platform==='win32')args.push('--x64');
else throw new Error('Build the installer on macOS or Windows.');
const child=spawn(process.execPath,args,{stdio:'inherit',env:{...process.env,CSC_IDENTITY_AUTO_DISCOVERY:'false',SYLON_PILOT_SERVICE_ORIGIN:verified.origin}});
child.on('exit',code=>process.exit(code||0));
