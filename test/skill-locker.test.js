import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

for (const wrapper of ['run', 'shim']) {
  test(`${wrapper}: missing executable and child signal cannot report success`, t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-locker-test-'));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const script = new URL(`../bin/skill-locker-${wrapper}.js`, import.meta.url).pathname;
    const invoke = command => spawnSync(process.execPath,
      [script, ...(wrapper === 'run' ? ['fixture', '--'] : ['fixture']), ...command],
      { env: { ...process.env, HOME: home }, encoding: 'utf8', timeout: 5000 });
    for (const code of [0, 7]) {
      assert.equal(invoke([process.execPath, '-e', `process.exit(${code})`]).status, code);
    }
    assert.equal(invoke([path.join(home, 'missing-executable')]).status, 1);
    assert.equal(invoke([process.execPath, '-e', 'process.kill(process.pid, "SIGTERM")']).status, 1);
  });
}
