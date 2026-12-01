#!/usr/bin/env node
// Only local booleans and counts leave this process. Private fixtures never reach stdout.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadConfig, configPathForHome } from '../src/home-privacy/index.js';
import { registrationFiles } from '../src/home-privacy/install.js';

try {
  const home = os.homedir();
  const config = loadConfig();
  const target = path.join(home, '.codex-shared/hooks/home-privacy');
  const unique = new Set();
  const summary = [];
  for (const file of registrationFiles()) {
    const real = fs.realpathSync(file);
    if (unique.has(real)) continue;
    unique.add(real);
    const registration = JSON.parse(fs.readFileSync(real, 'utf8'));
    const results = [];
    for (const event of ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop']) {
      const hooks = (registration.hooks?.[event] ?? []).flatMap(group => group.hooks ?? []).filter(hook => String(hook.command).includes('home-privacy'));
      if (hooks.length !== 1 || !hooks[0].command.startsWith('/bin/sh ') || !hooks[0].command.includes(target)) throw new Error('Bad registration');
      const cases = event === 'UserPromptSubmit'
        ? [{ prompt: 'run tests', expected: 0 }, { prompt: home + '/privacy-probe', expected: 2 }, ...config.emails.map(prompt => ({ prompt, expected: 2 }))]
        : event === 'Stop' ? [{ last_assistant_message: 'ready', expected: 0 }, { last_assistant_message: home + '/privacy-probe', expected: 2 }]
        : event === 'PreToolUse' ? [{ tool_name: 'Read', tool_input: { file_path: configPathForHome(home) }, expected: 'deny' }, { tool_name: 'Read', tool_input: { file_path: '.env.production' }, expected: 'deny' }]
        : [{ tool_response: { output: home + '/privacy-probe' }, expected: 'block' }];
      for (const { expected, ...input } of cases) {
        const result = spawnSync('/bin/sh', ['-c', hooks[0].command], { input: JSON.stringify({ hook_event_name: event, ...input }), encoding: 'utf8', timeout: 5000 });
        const text = (result.stdout ?? '') + (result.stderr ?? '');
        if (result.error || text.includes(home) || config.emails.some(email => text.toLowerCase().includes(email.toLowerCase()))) throw new Error('Unsafe hook output');
        if (typeof expected === 'number') {
          if (result.status !== expected) throw new Error('Wrong blocking status');
        } else {
          const json = JSON.parse(result.stdout);
          if (result.status !== 0 || (expected === 'deny' ? json.hookSpecificOutput?.permissionDecision : json.decision) !== expected) throw new Error('Wrong decision');
        }
      }
      results.push({ event, passed: true, scenarios: cases.length });
    }
    summary.push({ registration: path.basename(path.dirname(real)), results });
  }
  console.log(JSON.stringify({ passed: true, personalConfigurationValid: true, configuredAddressesChecked: config.emails.length, registrations: summary }));
} catch {
  console.error('[PRIVACY] Проверка установки не прошла. Личные значения и сообщения исключений не выведены.');
  process.exitCode = 1;
}
