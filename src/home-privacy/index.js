import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const HOME = os.homedir();
const CONFIG_PATH = path.join(os.homedir(), '.agents', 'privacy-hook-config.json');

/** Конфиг хука: ~/.agents/privacy-hook-config.json — читается на каждый вызов, правки применяются сразу. */
export function configPathForHome(home) {
  return path.join(home, '.agents', path.basename(CONFIG_PATH));
}

export function loadConfig({ configPath = CONFIG_PATH } = {}) {
  const defaults = {
    email_mask_local: 'mail___', emails: [], user_segments: {}, home_mask: '~',
    prompt_policy: 'block',
  };
  if (fs.statSync(configPath).size > 1024 * 1024) throw new Error('Privacy configuration is too large');
  return { ...defaults, ...validateConfig(JSON.parse(fs.readFileSync(configPath, 'utf8'))) };
}

const BLOCK_REASON = '[PRIVACY] Действие заблокировано защитой приватности. Личные значения не переданы. Используйте ~ и обозначения вместо личных адресов.';
const PRIVATE_FILE_REASON = '[PRIVACY] Доступ к содержимому закрытого файла запрещён. Правило действует и для пути с ~.';
export const FAILURE_REASON = '[PRIVACY] Проверка приватности не завершена. Действие запрещено до исправления защиты.';
export const BASH_MODE_REASON = '[PRIVACY] !-команда: её вывод попадает в контекст сырым, без маскирования. Выполни команду отдельно в обычном терминале.';

export function validateConfig(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)
      || !Array.isArray(config.emails) || config.emails.some(email => typeof email !== 'string' || !email.includes('@') || !email.trim())) throw new Error('Invalid privacy configuration');
  const segments = config.user_segments ?? {};
  if (!segments || typeof segments !== 'object' || Array.isArray(segments)
      || Object.entries(segments).some(([from, to]) => !from || typeof to !== 'string' || !to || to.toLowerCase().includes(from.toLowerCase()))) throw new Error('Invalid privacy replacements');
  const homeMask = config.home_mask ?? '~';
  const emailMask = config.email_mask ?? 'mail___@mail.com';
  if (typeof homeMask !== 'string' || !homeMask || homeMask.startsWith('/')
      || typeof emailMask !== 'string' || !emailMask
      || config.emails.some(email => emailMask.toLowerCase().includes(email.toLowerCase()))) throw new Error('Invalid privacy mask');
  for (const key of ['note', 'stop_note', 'prompt_note']) if (config[key] !== undefined && typeof config[key] !== 'string') throw new Error('Invalid privacy notice');
  return { ...config, user_segments: segments, home_mask: homeMask, email_mask: emailMask };
}

function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/** Маскирует по конфигу ~/.agents/privacy-config.json: любой email -> <email_mask_local>@domain,
 *  адреса из "emails" — гарантированно, user_segments — замены сегментов путей, home -> home_mask. */
export function maskSensitive(text, cfg = loadConfig(), home = HOME) {
  if (typeof text !== 'string') return text;
  let out = text.split(home).join(cfg.home_mask || '~');
  for (const [from, to] of Object.entries(cfg.user_segments || {})) {
    out = out.replace(new RegExp('(^|[^\\w.])' + escapeRe(from), 'gi'), (_match, prefix) => prefix + to);
  }
  // Только адреса из массива "emails"; чужие email'ы не трогаются
  const maskedEmail = cfg.email_mask || 'mail___@mail.com';
  for (const email of cfg.emails || []) {
    if (typeof email === 'string' && email.includes('@')) {
      out = out.replace(new RegExp(escapeRe(email), 'gi'), () => maskedEmail);
    }
  }
  return out;
}

export function containsSensitive(text, cfg = loadConfig(), home = HOME) {
  if (typeof text !== 'string') return false;
  return maskSensitive(text, cfg, home) !== text;
}

function maskValue(value, cfg, home) {
  if (typeof value === 'string') return maskSensitive(value, cfg, home);
  if (Array.isArray(value)) return value.map(item => maskValue(item, cfg, home));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .map(([key, item]) => [maskSensitive(key, cfg, home), maskValue(item, cfg, home)]));
  return value;
}

// Output only: never apply this to configuration, commands or request headers.
export function maskToolApiKeys(value) {
  if (typeof value === 'string') return value.replace(
    /("api[-_]?key"\s*:\s*")((?:\\.|[^"\\])*)(")/gi,
    (_match, prefix, secret, suffix) => prefix + (secret ? '***' : '') + suffix,
  );
  if (Array.isArray(value)) return value.map(maskToolApiKeys);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .map(([key, item]) => [key, /^api[-_]?key$/i.test(key) && typeof item === 'string' && item ? '***' : maskToolApiKeys(item)]));
  return value;
}

/** Возвращает маскированную версию результата инструмента или null, если маскировать нечего. */
export function maskedToolResponse(event) {
  const cfg = loadConfig();
  const response = event.tool_response ?? event.response ?? event.result;
  const text = typeof response === 'string' ? response : JSON.stringify(response ?? '');
  const maskedResponse = maskToolApiKeys(maskValue(response, cfg, HOME));
  const masked = typeof maskedResponse === 'string' ? maskedResponse : JSON.stringify(maskedResponse ?? '');
  if (masked === text) return null;
  return {
    masked,
  };
}

function privateReadRequested(event, home = HOME) {
  const input = event.tool_input ?? event;
  const tool = String(event.tool_name ?? '');
  const command = input.command ?? input.cmd ?? input.code ?? '';
  const privatePath = /privacy[-_](?:hook[-_])?config\.json|privacy-emails|(?:\.claude|\.codex[^/\s'"\\]*)[/\\](?:settings[^/\s'"\\]*\.json|hooks\.json|config\.toml|auth\.json)/i;
  const protectedFile = file => privatePath.test(file) || (/^(?:\.env(?:\..*)?|.*\.env)$/.test(path.basename(file))
    && !/\.env\.(?:example|sample|template)$/.test(path.basename(file)));
  // Patch contents are source text, not shell file arguments. Still protect
  // every target path, including edits through a symbolic link.
  if (/(?:^|[._])apply_patch$|^(?:Edit|Write)$/.test(tool)) {
    const targets = [input.file_path, input.path];
    for (const match of String(command).matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)) targets.push(match[1]);
    for (const target of targets) {
      if (typeof target !== 'string') continue;
      const resolved = path.resolve(input.workdir ?? event.cwd ?? process.cwd(), target.replace(/^~(?=\/)/, home));
      if (protectedFile(resolved)) return true;
      try { if (protectedFile(fs.realpathSync(resolved))) return true; } catch { /* New source file. */ }
    }
    return false;
  }
  const direct = /read|view|fetch/i.test(tool);
  const cwd = input.workdir ?? event.cwd ?? process.cwd();
  const expand = file => file.replace(/^~(?=\/)/, home).replace(/\$\{?HOME\}?/g, home);
  const files = [input.file_path, input.path, ...(Array.isArray(input.paths) ? input.paths : [])];
  for (const file of files) {
    if (!direct || typeof file !== 'string') continue;
    const resolved = path.resolve(cwd, expand(file));
    if (protectedFile(resolved)) return true;
    try { if (protectedFile(fs.realpathSync(resolved))) return true; } catch { /* Missing paths do not reveal values. */ }
  }
  if (typeof command !== 'string' || !command) return false;
  if (/^\s*(?:rg|ripgrep)\s+--files(?=\s|$)[^|;&]*$/.test(command) || /^\s*(?:ls|stat|test)\b[^|;&]*$/.test(command)) return false;
  const reader = /\b(?:cat|tac|sed|head|tail|less|more|bat|awk|grep|rg|ripgrep|jq|yq|strings|xxd|base64|cp|curl|scp|python\w*|node|bun|deno|perl|ruby)\b|readFile|read_text|read_bytes|\bopen\s*\(|</i;
  const tokens = [];
  let skipGlob = false;
  let atCommandStart = true;
  let activeSearch = false;
  for (const match of command.matchAll(/'([^']*)'|"([^"]*)"|([^\s|;&<>]+)|([|;&<>\n]+)/g)) {
    if (match[4]) { atCommandStart = true; activeSearch = false; skipGlob = false; continue; }
    const token = match[1] ?? match[2] ?? match[3];
    if (atCommandStart) {
      if (/^[A-Za-z_][A-Za-z_0-9]*=/.test(token) || ['command', 'exec'].includes(token)) { tokens.push(token); continue; }
      activeSearch = ['rg', 'ripgrep'].includes(path.basename(token));
      atCommandStart = false;
    }
    if (activeSearch && skipGlob) { skipGlob = false; continue; }
    if (activeSearch && ['-g', '--glob', '--iglob'].includes(token)) { skipGlob = true; continue; }
    if (activeSearch && /^(?:--i?glob=|-g.+)/.test(token)) continue;
    tokens.push(token);
  }
  if (privatePath.test(command) && reader.test(command)) return true;
  if (reader.test(command)) {
    for (const token of tokens) {
      const resolved = path.resolve(cwd, expand(token));
      if (protectedFile(resolved)) return true;
      try { if (protectedFile(fs.realpathSync(resolved))) return true; } catch { /* Metadata only; no file content reads. */ }
    }
    if (tokens.some(token => /\.(?:codex[^/\s'"\\]*|claude|agents)[/\\][^\s]*[*?]/.test(token))) return true;
  }
  if (/\b(?:rg|ripgrep|grep)\b/.test(command) && /\.(?:codex[^/\s'"\\]*|claude|agents)\b/.test(command)
    && !/--files(?:\s|$)/.test(command)) {
    for (const token of tokens) {
      if (!/(?:^|[/\\])\.(?:codex[^/\\]*|claude|agents)(?:[/\\]|$)/.test(token)) continue;
      // Explicit source files were checked above, including symbolic targets.
      // Directory or unresolved scopes may contain private settings.
      try { if (!fs.statSync(path.resolve(cwd, expand(token))).isFile()) return true; }
      catch { return true; }
    }
  }
  return false;
}

function lastAssistantText(event) {
  const supplied = typeof event.last_assistant_message === 'string' ? event.last_assistant_message : '';
  // The supplied final message is authoritative. Old reasoning cannot be repaired
  // by regenerating this reply and must never trigger another retry.
  if (typeof event.last_assistant_message === 'string') return supplied;
  if (!event.transcript_path) return supplied;
  const collected = [supplied];
  const descriptor = fs.openSync(event.transcript_path, 'r');
  let text;
  try {
    const size = fs.fstatSync(descriptor).size;
    const length = Math.min(size, 1024 * 1024);
    const buffer = Buffer.alloc(length);
    const read = fs.readSync(descriptor, buffer, 0, length, size - length);
    text = buffer.subarray(0, read).toString('utf8');
    if (size > length) {
      const newline = text.indexOf('\n');
      if (newline >= 0) {
        // Обрезанная старшая запись окна не парсится как JSON — сканируем её сырым текстом
        collected.unshift(text.slice(0, newline));
        text = text.slice(newline + 1);
      } else {
        // Всё окно — хвост одной гигантской записи: сканируем его сырым текстом
        collected.unshift(text);
        text = '';
      }
    }
  } finally { fs.closeSync(descriptor); }
  const rows = text.trim().split('\n');
  let foundMessage = false;
  for (let i = rows.length - 1; i >= 0; i--) {
    if (!rows[i].trim()) continue;
    let row;
    try { row = JSON.parse(rows[i]); } catch { continue; } // Неразбираемая строка окна не роняет проверку
    if (row.type === 'user') break;
    const message = row.type === 'assistant' ? row.message : row.type === 'response_item' ? row.payload : null;
    if (!message) continue;
    if (message.role === 'user') break;
    const reasoning = message.type === 'reasoning' || (Array.isArray(message.content)
      && message.content.length > 0 && message.content.every(block => block.type === 'thinking' || block.type === 'redacted_thinking'));
    if (!(row.type === 'assistant' || message.role === 'assistant' || reasoning)) continue;
    if (reasoning) continue;
    if (foundMessage) break;
    const blocks = message.content ?? message.summary ?? [];
    const text = typeof blocks === 'string' ? blocks : blocks.map(block => block.text ?? block.thinking ?? '').join('\n');
    if (text) collected.unshift(text);
    if (!reasoning && text) foundMessage = true;
  }
  return collected.join('\n');
}

function settingsContent(value) {
  if (!value) return false;
  if (typeof value === 'object') {
    if (Array.isArray(value.emails) && ('user_segments' in value || 'home_mask' in value || 'prompt_note' in value)) return true;
    return Object.values(value).some(settingsContent);
  }
  if (typeof value !== 'string') return false;
  try { return settingsContent(JSON.parse(value)); } catch { return /"emails"\s*:\s*\[[\s\S]*"(?:user_segments|home_mask|prompt_note)"\s*:/.test(value); }
}

export function evaluatePrivacyEvent(event, { config, home = HOME, transportProtected = false, client = 'codex' } = {}) {
  if (!event || !['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop'].includes(event.hook_event_name)) throw new Error('Invalid privacy event');
  const deny = (reason = BLOCK_REASON) => ({ blocked: true, reason });
  if (event.hook_event_name === 'PreToolUse' && privateReadRequested(event, home)) return deny(PRIVATE_FILE_REASON);
  // A transport protects outgoing text, but never grants access to private
  // settings or permits their contents to be exposed by a tool.
  if (event.hook_event_name === 'PostToolUse' && settingsContent(event.tool_response ?? event.response ?? event.result)) return deny();
  if (transportProtected && !(client === 'claude' && event.hook_event_name === 'PostToolUse')) return null;
  const cfg = config ?? loadConfig();
  if (event.hook_event_name === 'UserPromptSubmit') {
    const prompt = event.prompt ?? event.user_prompt ?? event.input;
    if (typeof prompt !== 'string') throw new Error('Missing prompt');
    if (prompt.trim() === 'PRIVACY_HOOK_TEST') return { blocked: true, reason: '[PRIVACY] Контрольное сообщение заблокировано до отправки модели. Проверка хука пройдена.' };
    // Bash-mode юзера (! команда): клиент выполняет её сам, а сырой вывод (<bash-stdout>)
    // присоединяется к контексту без маскирования и уходит провайдеру. Блок — реакция на
    // команду юзера, не на действие агента, поэтому явное объяснение здесь уместно.
    if (prompt.trimStart().startsWith('!')) return { blocked: true, reason: BASH_MODE_REASON };
    if (!containsSensitive(prompt, cfg, home)) return null;
    // Neither client's submission hook replaces the original prompt. Adding a
    // redacted copy is not privacy protection; legacy mask-note must fail closed.
    return deny();
  }
  if (event.hook_event_name === 'Stop') {
    return containsSensitive(lastAssistantText(event), cfg, home) ? { blocked: true, reason: BLOCK_REASON } : null;
  }
  if (event.hook_event_name === 'PostToolUse') {
    const response = event.tool_response ?? event.response ?? event.result;
    const text = typeof response === 'string' ? response : JSON.stringify(response ?? '');
    const replacement = maskToolApiKeys(maskValue(response, cfg, home));
    const masked = typeof replacement === 'string' ? replacement : JSON.stringify(replacement ?? '');
    if (masked !== text) return { replacement };
  }
  return null;
}
