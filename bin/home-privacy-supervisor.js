#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

// This process does not parse private settings. It bounds the worker before client timeout.
export function supervise(input, { worker = fileURLToPath(new URL('./home-privacy-worker.js', import.meta.url)), event = process.argv[2], timeout = 5000 } = {}) {
  const result = spawnSync(process.execPath, [worker, ...(event ? [event] : []), ...(process.argv[3] ? [process.argv[3]] : [])], {
    input, encoding: 'utf8', timeout, killSignal: 'SIGKILL', maxBuffer: 20 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) return { code: 2, output: '' };
  return { code: 0, output: result.stdout };
}
function readInput() {
  const chunks = [];
  let size = 0;
  const buffer = Buffer.alloc(65536);
  for (;;) {
    const read = fs.readSync(0, buffer, 0, buffer.length, null);
    if (!read) break;
    size += read;
    if (size > 8 * 1024 * 1024) throw new Error('Input exceeds privacy limit');
    chunks.push(Buffer.from(buffer.subarray(0, read)));
  }
  return Buffer.concat(chunks);
}
export function runSupervisedHook() {
  try {
    const result = supervise(readInput());
    if (result.code !== 0) throw new Error('Privacy check failed');
    process.stdout.write(result.output);
  } catch {
    process.stderr.write('[PRIVACY] Действие заблокировано: проверка приватности не завершена или обнаружены личные данные.\n');
    process.exitCode = 2;
  }
}
if (process.argv[1] && fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url))) runSupervisedHook();
