import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const events = ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop'];
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const privacyCommand = command => typeof command === 'string' && /(?:home-privacy-(?:prompt-|stop-)?hook\.js|home-privacy\/run\.sh)/.test(command);

export function registrationFiles({ home = os.homedir(), codexHome = home === os.homedir() ? process.env.CODEX_HOME : undefined, claudeHome = home === os.homedir() ? process.env.CLAUDE_CONFIG_DIR : undefined } = {}) {
  const files = new Set([path.join(home, '.codex-shared/hooks.json'), path.join(home, '.codex/hooks.json'), path.join(home, '.claude/settings.json')]);
  for (const entry of fs.readdirSync(home, { withFileTypes: true })) {
    if (!(entry.isDirectory() || entry.isSymbolicLink())) continue;
    const dir = path.join(home, entry.name);
    if (entry.name.startsWith('.codex') && (fs.existsSync(path.join(dir, 'hooks.json')) || fs.existsSync(path.join(dir, 'config.toml')))) files.add(path.join(dir, 'hooks.json'));
    if (/^\.claude[-_]/.test(entry.name) && fs.existsSync(path.join(dir, 'settings.json'))) files.add(path.join(dir, 'settings.json'));
  }
  if (codexHome) files.add(path.join(codexHome, 'hooks.json'));
  if (claudeHome) files.add(path.join(claudeHome, 'settings.json'));
  return [...files];
}

function resolveRegistration(file) {
  try { return fs.realpathSync(file); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    try {
      const stat = fs.lstatSync(file);
      if (stat.isSymbolicLink()) return path.resolve(path.dirname(file), fs.readlinkSync(file));
    } catch (missing) { if (missing.code !== 'ENOENT') throw missing; }
    return file;
  }
}

function runnerScript(node, fallbackNode) {
  return `#!/bin/sh
# Generated shared privacy launcher. Never expose interpreter diagnostics or stdin.
block() { printf '%s\\n' '[PRIVACY] Действие заблокировано: приватные данные обнаружены либо проверка не завершена.' >&2; exit 2; }
case "$1" in UserPromptSubmit|PreToolUse|PostToolUse|Stop) ;; *) block ;; esac
runner_dir=$(CDPATH= cd -- "$(dirname -- "$0")" 2>/dev/null && pwd) || block
privacy_node=${quote(node)}
if [ ! -x "$privacy_node" ]; then
  ${fallbackNode ? 'privacy_node=$(command -v node 2>/dev/null) || block' : 'block'}
fi
"$privacy_node" "$runner_dir/bin/home-privacy-supervisor.js" "$1" "$2" 2>/dev/null
privacy_status=$?
[ "$privacy_status" -eq 0 ] || block
`;
}

export function installHomePrivacy({ home = os.homedir(), codexHome = home === os.homedir() ? process.env.CODEX_HOME : undefined, claudeHome = home === os.homedir() ? process.env.CLAUDE_CONFIG_DIR : undefined, node = process.execPath, fallbackNode = true } = {}) {
  const target = path.join(home, '.codex-shared/hooks/home-privacy');
  const commandBase = '/bin/sh ' + quote(path.join(target, 'run.sh'));
  // Parse every registration before writing anything. Never read personal privacy values.
  const registrations = [...new Set(registrationFiles({ home, codexHome, claudeHome }).map(resolveRegistration))].map(file => {
    const original = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    const config = original === null ? {} : JSON.parse(original);
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Invalid hook registration');
    config.hooks ??= {};
    if (typeof config.hooks !== 'object' || Array.isArray(config.hooks)) throw new Error('Invalid hook registration');
    for (const event of events) {
      const groups = config.hooks[event] ?? [];
      if (!Array.isArray(groups) || groups.some(group => !Array.isArray(group.hooks))) throw new Error('Invalid hook registration');
      const kept = groups.flatMap(group => {
        const hooks = group.hooks.filter(hook => !privacyCommand(hook.command));
        return hooks.length ? [{ ...group, hooks }] : [];
      });
      const client = /(?:^|[/\\])\.claude(?:[-_][^/\\]*)?[/\\]/.test(file) ? 'claude' : 'codex';
      const entry = { hooks: [{ type: 'command', command: commandBase + ' ' + event + ' ' + client, timeout: 10 }] };
      if (event === 'PreToolUse' || event === 'PostToolUse') entry.matcher = '*';
      config.hooks[event] = [entry, ...kept];
    }
    return { file, original, updated: JSON.stringify(config, null, 2) + '\n' };
  });
  for (const dir of ['bin', 'src/home-privacy']) fs.mkdirSync(path.join(target, dir), { recursive: true, mode: 0o700 });
  for (const file of ['bin/home-privacy-hook.js', 'bin/home-privacy-prompt-hook.js', 'bin/home-privacy-stop-hook.js', 'bin/home-privacy-supervisor.js', 'bin/home-privacy-worker.js', 'bin/private-agent.js', 'src/home-privacy/index.js', 'src/home-privacy/cli.js', 'src/home-privacy/transport.js', 'src/home-privacy/launch.js', 'src/home-privacy/terminal.js', 'src/home-privacy/terminal.exp']) {
    fs.copyFileSync(path.join(source, file), path.join(target, file));
  }
  // Herdr recognizes a foreground Node launcher by its script basename.
  for (const client of ['codex', 'claude']) {
    fs.copyFileSync(path.join(source, 'bin/private-agent.js'), path.join(target, `bin/${client}.js`));
  }
  fs.writeFileSync(path.join(target, 'package.json'), JSON.stringify({ private: true, type: 'module' }) + '\n', { mode: 0o600 });
  fs.writeFileSync(path.join(target, 'run.sh'), runnerScript(node, fallbackNode), { mode: 0o700 });
  const changed = [];
  for (const { file, original, updated } of registrations) {
    if (original === updated) continue;
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    if (current !== original) throw new Error('Hook registrations changed concurrently; installation stopped');
    if (original !== null) fs.writeFileSync(file + '.before-home-privacy-' + Date.now(), original, { mode: 0o600, flag: 'wx' });
    const temporary = file + '.home-privacy-' + process.pid;
    fs.writeFileSync(temporary, updated, { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, file);
    changed.push(path.basename(path.dirname(file)));
  }
  return { target, registrations: registrations.length, changed };
}
