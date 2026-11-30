#!/usr/bin/env node
// Диагностика выводит только состояние регистраций, без команд и значений настроек.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = os.homedir();
const dirs = fs.readdirSync(home, { withFileTypes: true })
  .filter(entry => entry.name === '.claude' || entry.name.startsWith('.codex'))
  .filter(entry => entry.isDirectory() || entry.isSymbolicLink()).map(entry => entry.name);
for (const dir of dirs) {
  const file = path.join(home, dir, dir === '.claude' ? 'settings.json' : 'hooks.json');
  if (!fs.existsSync(file)) continue;
  let config;
  try { config = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { console.log(JSON.stringify({ environment: dir, valid: false })); continue; }
  const hooks = Object.entries(config.hooks ?? {}).flatMap(([event, groups]) =>
    (Array.isArray(groups) ? groups : []).flatMap(group => (group.hooks ?? [])
      .filter(hook => /home-privacy/.test(hook.command ?? '')).map(hook => {
        const command = hook.command;
        const tokens = [...command.matchAll(/'([^']*)'|"([^"]*)"|(\S+)/g)]
          .map(match => match[1] ?? match[2] ?? match[3]);
        const executable = tokens[0];
        let executableAvailable = null;
        if (executable.startsWith('/') || executable.startsWith('~')) {
          try { fs.accessSync(executable, fs.constants.X_OK); executableAvailable = true; }
          catch { executableAvailable = false; }
        }
        return { event, quotedTilde: /['"]~\//.test(command), executableAvailable,
          sharedRunner: command.includes(path.join(home, '.codex-shared/hooks/home-privacy/')),
          runnerAvailable: tokens[1] ? fs.existsSync(tokens[1]) : false,
          directScript: /home-privacy[^ ]*\.(?:js|mjs)$/.test(executable),
          timeout: hook.timeout ?? null };
      })));
  console.log(JSON.stringify({ environment: dir, valid: true, hooks }));
}
