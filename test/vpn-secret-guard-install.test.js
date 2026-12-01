import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {installVpnGuard} from '../bin/install-vpn-secret-guard.js';
test('isolated installation preserves existing hooks, is idempotent, installed handler masks output',()=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'vpn-guard-install-'));
 try {
  const dir=path.join(home,'.codex'); fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir,'hooks.json'),JSON.stringify({hooks:{PreToolUse:[{matcher:'Bash',hooks:[{type:'command',command:'existing-handler'}]}]}}));
  const first=installVpnGuard({home,codexHome:path.join(home,'active')});
  installVpnGuard({home,codexHome:path.join(home,'active')});
  const config=JSON.parse(fs.readFileSync(path.join(dir,'hooks.json'),'utf8'));
  assert.equal(config.hooks.PreToolUse.length,2);
  assert.equal(config.hooks.PreToolUse[0].hooks[0].command,'existing-handler');
  assert.equal(config.hooks.PostToolUse.length,1);
  const result=spawnSync(process.execPath,[path.join(first.target,'bin/vpn-secret-guard-hook.js'),'PostToolUse','codex'],{input:JSON.stringify({hook_event_name:'PostToolUse',tool_response:'trojan://synthetic-test-only@vpn.invalid:443'}),encoding:'utf8'});
  assert.equal(result.status,0);
  const output=JSON.parse(result.stdout);
  assert.ok(output.continue === false && output.stopReason.includes('*******@vpn.invalid:443'), result.stdout);
  assert.ok(!result.stdout.includes('synthetic-test-only'));
 }finally{fs.rmSync(home,{recursive:true,force:true});}
});
test('command handler passes malformed input through instead of blocking viewing',()=>{
 const result=spawnSync(process.execPath,['bin/vpn-secret-guard-hook.js'],{input:'not-json-private-input',encoding:'utf8'});
 assert.equal(result.status,0);
 assert.equal(result.stdout,'');
 assert.equal(result.stderr,'');
});
test('command handler allows safe statistics without output',()=>{
 const result=spawnSync(process.execPath,['bin/vpn-secret-guard-hook.js'],{input:JSON.stringify({hook_event_name:'PostToolUse',tool_response:{checked:10,working:2}}),encoding:'utf8'});
 assert.equal(result.status,0);assert.equal(result.stdout,'');assert.equal(result.stderr,'');
});
