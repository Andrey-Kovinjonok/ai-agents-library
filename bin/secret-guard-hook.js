#!/usr/bin/env node
// secret-guard-hook.js — ai-agents-library: PreToolUse guard секретов инфраструктуры
// (sing-box/fwknoprc/proxy-ссылки/Basic-auth/известные скомпрометированные литералы).
//
// Философия (2026-11-24, «ловить и подменять»):
//   литеральный секрет в КОМАНДЕ → updatedInput-маскирование (команда выполняется с *******,
//     в транскрипт ничего не утекает);
//   чтение чистого хранилища (файлы конфигов с creds) → deny (маскировать нечего — это store);
//   команды, чей ВЫВОД содержит creds (proxy_string, users) → deny (TODO: PostToolUse-маскировщик).
//
// Универсальный протокол:
//   --harness claude → stdin JSON {tool_name, tool_input}; deny = permissionDecision,
//     mask = hookSpecificOutput.updatedInput (команда выполняется в маскированном виде)
//   --harness codex (или без harness) → deny = stderr + exit 2, allow = exit 0
//     (codex не умеет переписывать input — маскирование подменой недоступно, только deny)
//
// Установка (Claude Code, settings.json hooks.PreToolUse):
//   node <lib>/bin/secret-guard-hook.js --harness claude
'use strict';

const args = process.argv.slice(2);
const hIdx = args.indexOf('--harness');
const harness = hIdx >= 0 ? args[hIdx + 1] : '';

// Правила-подмены: литеральные секреты в тексте команды (маскируются, команда продолжает работать)
const MASK_RULES = [
  [/((?:vless|vmess|naive\+?https?|tuic|anytls|juicity|snell|mieru|trusttunnel|hysteria2?|hy2):\/\/)[^\s@\/]+@/gi, '$1*******@'],
  [/((?:vless|vmess|tuic|anytls|juicity|hysteria2?):\/\/)[^\s@\/]{16,}/gi, '$1*******'],
  [/(Basic\s+)[A-Za-z0-9+/]{16,}={0,2}/g, '$1*******'],
  [/66d268e9|FJHG64Nl/gi, '*******'],
];

// Output-risk команды (proxy_string, users, конфиги sing-box) НЕ блокируются и НЕ спрашиваются:
// PostToolUse-хук (зарегистрирован 2026-11-27) маскирует creds в фактическом выводе.
// Если PostToolUse отключат — вспомнить: сюда вернуть ask как fail-safe.

// JSON-поля паролей маскируются в выводе только при VPN-контексте, чтобы не задевать
// невинные выводы тестов и исходников
const JSON_SECRET_FIELDS = /("(?:password|passwd|uuid|secret|token|private_?key)"\s*:\s*")[^"]{6,}(")/gi;
const VPN_CONTEXT = /sing-box|zeroblock|vless|vmess|hysteria|hy2|naive|tuic|anytls|juicity|snell|mieru|proxy_?string/i;

// Чистые хранилища: чтение самих файлов creds — deny (как .env)
const FILE_RULES = [
  [/fwknoprc/, 'fwknoprc содержит SPA-ключи'],
  [/\/etc\/config\/zeroblock/, 'zeroblock UCI содержит proxy_string с creds'],
  [/sing-box.*config\.json|30-outbounds\.json/, 'конфиг sing-box содержит users/creds'],
  [/naive.*config\.json/, 'naive config содержит creds'],
];

function matchFileDeny(path) {
  for (const [re, msg] of FILE_RULES) if (re.test(path)) return msg;
  return '';
}

function maskSecrets(text) {
  let out = text;
  for (const [re, replacement] of MASK_RULES) out = out.replace(re, replacement);
  if (VPN_CONTEXT.test(out)) out = out.replace(JSON_SECRET_FIELDS, '$1*******$2');
  return out;
}

function maskDeep(value) {
  if (typeof value === 'string') return maskSecrets(value);
  if (Array.isArray(value)) return value.map(maskDeep);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = maskDeep(v);
    return out;
  }
  return value;
}

let raw = '';
process.stdin.on('data', (d) => (raw += d));
process.stdin.on('end', () => {
  let ev = {};
  try { ev = JSON.parse(raw || '{}'); } catch {}
  const eventName = ev.hook_event_name || 'PreToolUse';

  // PostToolUse: мягкий режим — маскируем фактический вывод, структура сохраняется
  if (eventName === 'PostToolUse') {
    const source = ev.tool_response ?? ev.tool_output ?? '';
    const masked = maskDeep(source);
    if (JSON.stringify(masked) === JSON.stringify(source)) process.exit(0);
    if (harness === 'claude') {
      process.stdout.write(JSON.stringify({
        hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: masked },
      }));
      process.exit(0);
    }
    process.stdout.write(JSON.stringify({ continue: false, stopReason: 'вывод содержал секреты, замаскирован' }));
    process.exit(0);
  }

  const tool = ev.tool_name || '';
  const inp = ev.tool_input || ev;
  const cmd = String(inp.command || '');
  const path = String(inp.file_path || inp.path || '');
  const pattern = String(inp.pattern || '');
  const blob = `${cmd}\n${path}\n${pattern}`;

  // Чистые хранилища: чтение deny и для claude — маскировать нечего
  const storeDeny = tool === 'Read' ? matchFileDeny(path) : '';
  if (storeDeny) {
    const msg = '⛔ SECRET-GUARD: ' + storeDeny + ' — это чистое хранилище creds; маскированные выборки (address/port/tag) или счётчики.';
    if (harness === 'claude') {
      process.stdout.write(JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: msg,
        },
      }));
      process.exit(0);
    }
    process.stderr.write(msg + '\n');
    process.exit(2);
  }

  // Литеральный секрет в команде — маскируем updatedInput, команда выполняется с *******
  if (harness === 'claude' && cmd) {
    const masked = maskSecrets(cmd);
    if (masked !== cmd) {
      process.stdout.write(JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          updatedInput: { ...inp, command: masked },
        },
      }));
      process.exit(0);
    }
  }

  process.exit(0);
});
