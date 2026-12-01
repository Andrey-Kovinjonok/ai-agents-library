import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installHomePrivacy } from './install.js';

const marker = '# agent-private-transport';
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
function writeWithBackup(file, content, mode = 0o700) {
  if (fs.existsSync(file) && !fs.lstatSync(file).isSymbolicLink() && fs.readFileSync(file, 'utf8') === content) return false;
  if (fs.existsSync(file) || fs.existsSync(path.dirname(file)) && (() => { try { fs.lstatSync(file); return true; } catch { return false; } })()) {
    const backup = file + '.before-private-transport-' + Date.now();
    fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(backup, 0o600);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.private-' + process.pid;
  fs.writeFileSync(temp, content, { mode, flag: 'wx' });
  fs.renameSync(temp, file);
  return true;
}
export function installPrivacyLaunchers({ home = os.homedir(), node = process.execPath, codexExecutable = '/opt/homebrew/bin/codex', claudeExecutable = path.join(home, '.local/bin/claude') } = {}) {
  const local = path.join(home, '.local/bin');
  const originals = path.join(home, '.agents/private-client-bin');
  const candidates = [['codex', codexExecutable], ['claude', claudeExecutable]];
  fs.mkdirSync(originals, { recursive: true, mode: 0o700 });
  const targets = [];
  for (const [client, file] of candidates) {
    if (!fs.existsSync(file)) continue;
    const saved = path.join(originals, client);
    const managed = fs.statSync(file).size < 16384 && fs.readFileSync(file, 'utf8').includes(marker);
    if (managed) { if (!fs.existsSync(saved)) throw new Error('Missing original client'); }
    else {
      const real = fs.realpathSync(file);
      if (fs.existsSync(saved) && fs.realpathSync(saved) !== real) throw new Error('Original client changed');
      if (!fs.existsSync(saved)) fs.symlinkSync(real, saved);
    }
    targets.push([client, saved]);
  }
  if (!targets.length) throw new Error('No clients available');
  const installed = installHomePrivacy({ home, node });
  const changed = [];
  for (const [client, executable] of targets) {
    const runner = path.join(installed.target, `bin/${client}.js`);
    const script = '#!/bin/sh\n' + marker + '\nexec ' + quote(node) + ' ' + quote(runner) + ' ' + client + ' ' + quote(executable) + ' "$@"\n';
    if (writeWithBackup(path.join(local, client), script)) changed.push(client);
  }
  const cx = path.join(local, 'cx');
  if (targets.some(([client]) => client === 'codex')) {
    if (fs.existsSync(cx)) {
      const original = fs.readFileSync(cx, 'utf8');
      const updated = original.replace(/\bcodex(?= -c 'cli_auth_credentials_store=)/g, '"$HOME/.local/bin/codex"');
      if (original !== updated) { writeWithBackup(cx, updated); changed.push('cx'); }
    }
    const shellFile = path.join(home, '.zshrc.d/codex-privacy.zsh');
    writeWithBackup(shellFile, marker + '\ncodex() { command "$HOME/.local/bin/codex" "$@"; }\n', 0o600);
    const rc = path.join(home, '.zshrc');
    const original = fs.existsSync(rc) ? fs.readFileSync(rc, 'utf8') : '';
    const line = '[ -f "$HOME/.zshrc.d/codex-privacy.zsh" ] && source "$HOME/.zshrc.d/codex-privacy.zsh"';
    if (!original.includes(line)) { writeWithBackup(rc, original + '\n' + line + '\n', 0o600); changed.push('shell-startup'); }
  }
  return { clients: targets.map(([client]) => client), changed };
}
