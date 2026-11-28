#!/usr/bin/env node
// install-secret-guard-posttooluse.js — добавить PostToolUse-запись SECRET-GUARD
// в ~/.claude/settings.json (идемпотентно: дубль не создаст, бэкап делает сам).
// Запуск юзером: node ~/WORK/GITHUB/AI/ai-agents-library/bin/install-secret-guard-posttooluse.js
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const home = os.homedir();
const f = path.join(home, '.claude', 'settings.json');
const command = "'" + path.join(home, '.nvm', 'versions', 'node', 'v26.3.0', 'bin', 'node') + "' '"
  + path.join(home, 'WORK', 'GITHUB', 'AI', 'ai-agents-library', 'bin', 'secret-guard-hook.js') + "' --harness claude";

const original = fs.readFileSync(f, 'utf8');
const backup = f + '.before-posttooluse-' + new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
fs.copyFileSync(f, backup);

const c = JSON.parse(original);
c.hooks ??= {};
c.hooks.PostToolUse ??= [];
const exists = c.hooks.PostToolUse.some(g => (g.hooks ?? []).some(h => String(h.command ?? '').includes('secret-guard-hook.js')));
if (exists) {
  console.log('PostToolUse secret-guard уже зарегистрирован — ничего не меняю');
  process.exit(0);
}
c.hooks.PostToolUse.push({ matcher: '*', hooks: [{ type: 'command', command, timeout: 30 }] });
const updated = JSON.stringify(c, null, 2) + '\n';
JSON.parse(updated);
fs.writeFileSync(f, updated);
const groups = c.hooks.PostToolUse.length;
const hooks = c.hooks.PostToolUse.reduce((n, g) => n + (g.hooks ?? []).length, 0);
console.log('добавлено: PostToolUse matcher=* secret-guard (claude)');
console.log('PostToolUse теперь: ' + groups + ' групп, ' + hooks + ' хуков');
console.log('бэкап: ' + backup);
