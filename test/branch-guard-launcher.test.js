import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

test('branch and permission launchers fail closed when shared modules cannot load', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-launcher-failure-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'bin'));
  fs.writeFileSync(path.join(root, 'package.json'), '{"type":"module"}');
  for (const name of ['git-branch-guard-hook.js', 'git-action-guard-hook.js']) {
    fs.copyFileSync(new URL('../bin/' + name, import.meta.url), path.join(root, 'bin', name));
  }
  const invoke = name => spawnSync(process.execPath, [path.join(root, 'bin', name)], {
    input: JSON.stringify({ hook_event_name: 'PreToolUse', cwd: root, tool_input: { command: 'git commit -m example' } }), encoding: 'utf8',
  });
  let result = invoke('git-branch-guard-hook.js');
  assert.equal(result.status, 0);
  assert.equal(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(invoke('git-action-guard-hook.js').status, 2);
  fs.mkdirSync(path.join(root, 'src/branch-guard'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src/branch-guard/hook.js'), 'export const broken = ;');
  result = invoke('git-branch-guard-hook.js');
  assert.equal(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(result.stderr.includes(root), false);
});
