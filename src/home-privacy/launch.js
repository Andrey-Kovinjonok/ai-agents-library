import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startPrivacyTransport } from './transport.js';
import { loadConfig } from './index.js';
import { maskTerminalOutput } from './terminal.js';

// Only routing strings are interpreted. The full configuration and credentials
// stay local; nothing from it is printed or copied into a model message.
function routingSettings(text) {
  let section = '';
  const values = {};
  for (const raw of text.split('\n')) {
    const header = raw.match(/^\s*\[([^\]]+)\]\s*(?:#.*)?$/);
    if (header) { section = header[1].replace(/"([^".]*)"|'([^'.]*)'/g, (_, a, b) => a ?? b); continue; }
    const match = raw.match(/^\s*([\w.-]+)\s*=\s*(.*)$/);
    if (!match || !['model_provider', 'chatgpt_base_url', 'openai_base_url', 'base_url', 'cli_auth_credentials_store'].includes(match[1].split('.').at(-1))) continue;
    const input = match[2], literal = input.match(/^'([^']*)'\s*(?:#.*)?$/), basic = input.match(/^("(?:[^"\\]|\\.)*")\s*(?:#.*)?$/);
    if (!literal && !basic) throw new Error('Unsupported routing value');
    values[(section ? section + '.' : '') + match[1]] = literal ? literal[1] : JSON.parse(basic[1]);
  }
  return values;
}
export function codexRouting({ home = os.homedir(), env = process.env, args = [] } = {}) {
  const dir = env.CODEX_HOME || path.join(home, '.codex');
  const file = path.join(dir, 'config.toml');
  const settings = fs.existsSync(file) ? routingSettings(fs.readFileSync(file, 'utf8')) : {};
  let profile;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-p' || arg === '--profile') profile = args[++i];
    else if (arg.startsWith('--profile=')) profile = arg.slice(10);
  }
  if (profile) for (const key of ['model_provider', 'chatgpt_base_url', 'openai_base_url', 'cli_auth_credentials_store']) {
    const value = settings['profiles.' + profile + '.' + key]; if (value !== undefined) settings[key] = value;
  }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const entry = arg === '-c' || arg === '--config' ? args[++i] : arg.startsWith('--config=') ? arg.slice(9) : arg.startsWith('-c') && arg.length > 2 ? arg.slice(2) : null;
    if (!entry) continue;
    const eq = entry.indexOf('='); if (eq < 0) continue;
    const key = entry.slice(0, eq).trim();
    if (!/(?:^|\.)(?:model_provider|chatgpt_base_url|openai_base_url|base_url|cli_auth_credentials_store)$/.test(key)) continue;
    Object.assign(settings, routingSettings(entry));
  }
  const provider = settings.model_provider || 'openai';
  const apiOverride = settings.openai_base_url || env.OPENAI_BASE_URL;
  const routes = {
    chatgpt: settings.chatgpt_base_url || 'https://chatgpt.com/backend-api',
    api: apiOverride || 'https://api.openai.com/v1',
  };
  const providerUrl = settings['model_providers.' + provider + '.base_url'];
  if (providerUrl) routes.custom = providerUrl;
  else if (provider !== 'openai') throw new Error('Missing provider route');
  return { routes, provider, apiOverride, authStore: settings.cli_auth_credentials_store };
}
const codexOptionsWithValue = new Set([
  '-c', '--config', '--enable', '--disable', '--remote', '--remote-auth-token-env',
  '-i', '--image', '-m', '--model', '--local-provider', '-p', '--profile',
  '-s', '--sandbox', '-C', '--cd', '--add-dir', '-a', '--ask-for-approval',
]);
const codexUtilityCommands = new Set([
  'exec', 'e', 'review', 'login', 'logout', 'mcp', 'plugin', 'app-server', 'remote-control',
  'app', 'completion', 'update', 'doctor', 'sandbox', 'debug', 'apply', 'a', 'queue',
  'archive', 'delete', 'migrate-rollouts', 'unarchive', 'cloud', 'exec-server', 'features', 'help',
]);

export function usesInteractiveTerminal(client, args) {
  if (client === 'claude') {
    const separator = args.indexOf('--');
    return !args.slice(0, separator < 0 ? undefined : separator).some(arg => ['-p', '--print', '-h', '--help', '-v', '--version'].includes(arg));
  }
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--') return true;
    if (['-h', '--help', '-V', '--version'].includes(arg)) return false;
    if (codexOptionsWithValue.has(arg)) index++;
    else if (!arg.startsWith('-')) return !codexUtilityCommands.has(arg);
  }
  return true;
}

function readCodexLoginMode({ executable, env, authStore }) {
  const args = authStore ? ['-c', 'cli_auth_credentials_store=' + JSON.stringify(authStore)] : [];
  const result = spawnSync(executable, [...args, 'login', 'status'], {
    env, encoding: 'utf8', stdio: ['ignore', 'ignore', 'pipe'], timeout: 5000,
  });
  if (result.status === 0 && /^Logged in using (?:ChatGPT|access token|personal access token)\r?$/m.test(result.stderr)) return 'chatgpt';
}

export async function launchPrivateClient({ client, executable, args = [], env = process.env, home = os.homedir(), config = loadConfig, spawnClient = spawn } = {}) {
  if (!['codex', 'claude'].includes(client) || !executable) throw new Error('Invalid client');
  const terminalConfig = config(); // Verify local rules before starting a client. Never print them.
  const selection = client === 'codex' ? codexRouting({ home, env, args }) : { routes: { anthropic: env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com' } };
  const usesDefaultOpenAi = client === 'codex' && !selection.apiOverride && !selection.routes.custom;
  const chatgptLogin = usesDefaultOpenAi && readCodexLoginMode({
    executable, env: { ...env, CODEX_HOME: env.CODEX_HOME || path.join(home, '.codex') }, authStore: selection.authStore,
  }) === 'chatgpt';
  const gateway = await startPrivacyTransport({ routes: selection.routes, env, home, config, chatgptHttps: client === 'codex' });
  const childEnv = { ...env, AGENT_PRIVACY_HEALTH_URL: gateway.healthUrl };
  const bypass = [env.NO_PROXY, env.no_proxy, '127.0.0.1', 'localhost'].filter(Boolean).join(',');
  childEnv.NO_PROXY = bypass; childEnv.no_proxy = bypass;
  const overrides = [];
  if (client === 'codex') {
    const modelBaseUrl = chatgptLogin ? gateway.routes.chatgpt + '/codex' : gateway.routes.api;
    for (const [key, value] of Object.entries({ chatgpt_base_url: gateway.routes.chatgpt, openai_base_url: modelBaseUrl, 'features.responses_websockets': false, 'features.responses_websockets_v2': false })) overrides.push('-c', key + '=' + JSON.stringify(value));
    if (gateway.routes.custom) overrides.push('-c', 'model_providers.' + selection.provider + '.base_url=' + JSON.stringify(gateway.routes.custom));
    childEnv.OPENAI_BASE_URL = modelBaseUrl;
    childEnv.CODEX_CA_CERTIFICATE = gateway.caPath;
  } else childEnv.ANTHROPIC_BASE_URL = gateway.routes.anthropic;
  const separator = args.indexOf('--');
  const protectedArgs = separator < 0 ? [...args, ...overrides] : [...args.slice(0, separator), ...overrides, ...args.slice(separator)];
  const terminal = process.platform === 'darwin' && spawnClient === spawn
    && process.stdin.isTTY && process.stdout.isTTY && usesInteractiveTerminal(client, args);
  let child;
  try {
    if (terminal) {
      const bridge = fileURLToPath(new URL('./terminal.exp', import.meta.url));
      child = spawnClient('/usr/bin/expect', ['-N', '-n', '-f', bridge, executable, ...protectedArgs], {
        stdio: ['inherit', 'pipe', 'pipe'], env: childEnv,
      });
      const username = home === os.homedir() ? os.userInfo().username : path.basename(home);
      child.stdout.pipe(maskTerminalOutput(home, username, terminalConfig)).pipe(process.stdout, { end: false });
      child.stderr.pipe(maskTerminalOutput(home, username, terminalConfig)).pipe(process.stderr, { end: false });
    } else {
      child = spawnClient(executable, protectedArgs, { stdio: 'inherit', env: childEnv });
    }
  }
  catch { await gateway.close(); throw new Error('Client could not start'); }
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  const handlers = signals.map(signal => () => child.kill(signal));
  signals.forEach((signal, i) => process.on(signal, handlers[i]));
  try {
    return await new Promise(resolve => { child.once('error', () => resolve(1)); child.once(terminal ? 'close' : 'exit', (code, signal) => resolve(code ?? (signal === 'SIGINT' ? 130 : 1))); });
  } finally {
    signals.forEach((signal, i) => process.removeListener(signal, handlers[i]));
    await gateway.close();
  }
}
