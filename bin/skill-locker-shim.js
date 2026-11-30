#!/usr/bin/env node
// Стаб-исполнитель: skill-locker-shim.js <реальная_команда...>
// Если basename команды в commands[] локера — отказ; иначе прозрачный запуск.
import { spawnSync } from 'node:child_process';
import { loadLocker, isBlockedCommand } from '../src/skill-locker/index.js';

// argv: <имя-для-проверки> <реальная_команда> [аргументы...]
const argv = process.argv.slice(2);
if (argv.length < 2) process.exit(0);
const name = argv[0];
if (isBlockedCommand(name, loadLocker())) {
  process.stderr.write('[skill-locker] «' + name + '» отключён в ~/.agents/skill-locker.json. Чтобы включить, убери его из commands в том конфиге.\n');
  process.exit(1);
}
const r = spawnSync(argv[1], argv.slice(2), { stdio: 'inherit' });
process.exit(r.status ?? 1);
