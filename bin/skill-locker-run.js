#!/usr/bin/env node
// Обёртка для hooks.json: skill-locker-run.js <key> -- <оригинальная команда...>
// key есть в hooks[] конфига локера -> тихий exit 0 (хук отключён), иначе прозрачный запуск.
import { spawnSync } from 'node:child_process';
import { loadLocker, isBlockedHook } from '../src/skill-locker/index.js';

const argv = process.argv.slice(2);
const sep = argv.indexOf('--');
const key = sep > 0 ? argv[0] : '';
const rest = sep > 0 ? argv.slice(sep + 1) : argv;
if (key && isBlockedHook(key, loadLocker())) process.exit(0);
if (!rest.length) process.exit(0);
const r = spawnSync(rest[0], rest.slice(1), { stdio: 'inherit' });
process.exit(r.status ?? 1);
