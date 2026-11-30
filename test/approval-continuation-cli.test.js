import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

test('project permission delegation uses the explicitly selected temporary home', t => {
  if (!fs.existsSync('/usr/bin/python3')) { t.skip('Optional Python delegate is unavailable'); return; }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'approval-cli-home-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hooks = path.join(home, '.codex', 'hooks');
  fs.mkdirSync(hooks, { recursive: true });
  const expected = { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny' } } };
  fs.writeFileSync(path.join(hooks, 'project_approvals.py'), `print(${JSON.stringify(JSON.stringify(expected))})\n`);
  const result = spawnSync(process.execPath, [new URL('../bin/approval-continuation-hook.js', import.meta.url).pathname,
    '--user-home', home], {
    input: JSON.stringify({ hook_event_name: 'PermissionRequest' }), encoding: 'utf8',
    env: { ...process.env, HOME: home }, timeout: 10000,
  });
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout), expected);
});
