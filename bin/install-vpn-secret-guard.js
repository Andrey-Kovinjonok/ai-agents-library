#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
export function installVpnGuard({home=os.homedir(),codexHome=process.env.CODEX_HOME,node=process.execPath}={}) {
 const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
 const target=path.join(home,'.agents/hooks/vpn-secret-guard');
 for(const dir of ['bin','src/vpn-secrets']) fs.mkdirSync(path.join(target,dir),{recursive:true,mode:0o700});
 for(const name of ['bin/vpn-secret-guard-hook.js','src/vpn-secrets/index.js']) fs.copyFileSync(path.join(root,name),path.join(target,name));
 fs.writeFileSync(path.join(target,'package.json'),JSON.stringify({private:true,type:'module'}),{mode:0o600});
 const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";
 const command=quote(node)+' '+quote(path.join(target,'bin/vpn-secret-guard-hook.js'));
 const locations=new Set([path.join(home,'.codex'),path.join(home,'.codex-codex_env_1'),codexHome].filter(Boolean));
 const results=[];
 for(const dir of locations) {
  const file=path.join(dir,'hooks.json');
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const original=fs.existsSync(file)?fs.readFileSync(file,'utf8'):null;
  const config=original?JSON.parse(original):{};
  config.hooks??={};
  for(const event of ['PreToolUse','PostToolUse']) {
   config.hooks[event]??=[];
   const found=config.hooks[event].some(group=>(group.hooks??[]).some(h=>h.command===command));
   if(!found) config.hooks[event].push({matcher:'*',hooks:[{type:'command',command,timeout:15}]});
  }
  const updated=JSON.stringify(config,null,2)+'\n';
  if(updated!==original) {
   if(original!==null) fs.writeFileSync(file+'.before-vpn-guard-'+Date.now(),original,{mode:0o600,flag:'wx'});
   const temporary=file+'.vpn-guard-'+process.pid;
   fs.writeFileSync(temporary,updated,{mode:0o600});fs.renameSync(temporary,file);
  }
  results.push(file);
 }
 return {target,configs:results};
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) console.log(JSON.stringify(installVpnGuard()));
