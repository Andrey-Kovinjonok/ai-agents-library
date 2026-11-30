import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installPrivacyLaunchers } from '../src/home-privacy/install-launchers.js';

test('installer wraps both clients and cx, leaves account config intact and is repeatable', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'private-install-'));
  try {
    const local = path.join(home, '.local/bin'); fs.mkdirSync(local, { recursive: true });
    const binary = path.join(home, 'real-codex'); fs.writeFileSync(binary, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    const claude = path.join(home, 'real-claude'); fs.writeFileSync(claude, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    fs.symlinkSync(claude, path.join(local, 'claude'));
    fs.writeFileSync(path.join(local, 'cx'), 'exec env CODEX_HOME="$dir" codex -c \'cli_auth_credentials_store="file"\' "$@"\n');
    const account = path.join(home, '.codex-example'); fs.mkdirSync(account);
    const toml = 'model="fixture"\n'; fs.writeFileSync(path.join(account, 'config.toml'), toml);
    const options = { home, codexExecutable: binary };
    assert.deepEqual(installPrivacyLaunchers(options).clients, ['codex', 'claude']);
    const installedBin = path.join(home, '.codex-shared/hooks/home-privacy/bin');
    for (const client of ['codex', 'claude']) {
      const entry = path.join(installedBin, `${client}.js`);
      assert.ok(fs.readFileSync(path.join(local, client), 'utf8').includes(entry));
      assert.deepEqual(fs.readFileSync(entry), fs.readFileSync(path.join(installedBin, 'private-agent.js')));
    }
    assert.match(fs.readFileSync(path.join(local, 'cx'), 'utf8'), /\.local\/bin\/codex/);
    assert.equal(fs.readFileSync(path.join(account, 'config.toml'), 'utf8'), toml);
    assert.equal(fs.realpathSync(path.join(home, '.agents/private-client-bin/claude')), fs.realpathSync(claude));
    assert.deepEqual(installPrivacyLaunchers(options).changed, []);
  } finally { fs.rmSync(home, { recursive: true }); }
});
