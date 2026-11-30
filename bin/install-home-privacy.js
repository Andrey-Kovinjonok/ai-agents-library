#!/usr/bin/env node
import { installHomePrivacy } from '../src/home-privacy/install.js';
try {
  const result = installHomePrivacy();
  console.log(JSON.stringify({ installed: true, sharedLocation: '~/.codex-shared/hooks/home-privacy/', registrations: result.registrations, changed: result.changed }));
} catch {
  console.error('[PRIVACY] Установка не завершена. Значения настроек не выведены.');
  process.exitCode = 1;
}
