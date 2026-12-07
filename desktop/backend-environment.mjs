// The local backend receives explicit Sylon settings, not the parent's secrets.
// Windows also needs SystemRoot for Winsock initialization.
export function backendOperatingEnvironment({platform=process.platform,environment=process.env}={}) {
  if(platform!=='win32')return {};
  // Windows names are case-insensitive. Emit one canonical spelling only.
  const name=Object.hasOwn(environment,'SystemRoot')?'SystemRoot':Object.keys(environment).find(key=>key.toLowerCase()==='systemroot');
  const value=name===undefined?undefined:environment[name];
  return typeof value==='string'&&value.trim()?{SystemRoot:value}:{};
}
