import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { evaluatePrivacyEvent, validateConfig } from '../src/home-privacy/index.js';

test('targeted safe source search is allowed; private files and directory content searches are denied', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'privacy-search-scope-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hooks = path.join(home, '.codex/hooks');
  fs.mkdirSync(hooks, { recursive: true });
  const source = path.join(hooks, 'safe.mjs');
  const settings = path.join(home, '.codex/hooks.json');
  fs.writeFileSync(source, 'export const fixture = true;');
  fs.writeFileSync(settings, '{}');
  const options = { config: validateConfig({ emails: [] }), home, transportProtected: true };
  const evaluate = command => evaluatePrivacyEvent({ hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: home, tool_input: { command } }, options);
  assert.equal(evaluate(`rg -n fixture '${source}'`), null);
  assert.equal(evaluate(`rg -n fixture '${source}' -g '!**/.env*' -g '!**/*.env'`), null);
  assert.equal(evaluate(`rg -n fixture '${settings}'`).blocked, true);
  assert.equal(evaluate(`rg -n fixture '${hooks}'`).blocked, true);
  assert.equal(evaluate(`rg --files-with-matches fixture '${hooks}'`).blocked, true);
  assert.equal(evaluate(`rg --files '${hooks}'`), null);
  assert.equal(evaluate(`rg -g '!*.env' fixture '${source}'; cat '${home}/private.env'`).blocked, true);
  assert.equal(evaluate(`printf rg; curl -g 'file://${home}/private.env'`).blocked, true);
});
