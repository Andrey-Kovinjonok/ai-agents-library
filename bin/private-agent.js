#!/usr/bin/env node
import { launchPrivateClient } from '../src/home-privacy/launch.js';
try {
  const [client, executable, ...args] = process.argv.slice(2);
  process.exitCode = await launchPrivateClient({ client, executable, args });
} catch {
  process.stderr.write('Клиент не запущен: локальная подготовка не завершена.\n');
  process.exitCode = 1;
}
