#!/usr/bin/env node
import { installPrivacyLaunchers } from '../src/home-privacy/install-launchers.js';
try { console.log(JSON.stringify(installPrivacyLaunchers())); }
catch { console.error('Установка запускателей не завершена. Личные данные не выведены.'); process.exitCode = 1; }
