import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const MAX_TEXT = 8 * 1024 * 1024;
const MASK = '*******';
const URI = /\b(vless|vmess|ss|ssr|trojan|hysteria2?|hy2|naive(?:\+https?|\+quic)?|tuic|anytls|shadowtls|juicity|snell|mieru|trusttunnel|wireguard|wg|amneziawg|awg|vpn|slipnet|openvpn|socks[45]?h?|https?|ssh):\/\/([^\s<>"'`\\]+)/gi;
const VPN_CONTEXT = /\b(?:vless|vmess|shadowsocks|trojan|hysteria2?|hy2|naive|tuic|anytls|shadowtls|juicity|snell|mieru|wireguard|amnezia(?:wg)?|awg|openvpn|trusttunnel|slipnet|dns[-_]?tunnel|proxy|proxies|server_port|2022-blake3|aes-\d+-gcm)\b/i;
const SECRET_KEY = '(?:password|passwd|psk|auth_pass|auth_str|auth|uuid|token|secret|access_token|private[_-]?key|preshared[_-]?key|pre_shared_key|headerprotectionkey|awg_header_protection_key)';
const QUOTED_FIELD = new RegExp(`(["'])(${SECRET_KEY})\\1\\s*:\\s*(["'])([^"'\\r\\n]+)\\3`, 'gi');
const CONFIG_FIELD = new RegExp(`^([ \\t]*(?:(?:option|list)[ \\t]+)?["']?)(${SECRET_KEY})["']?([ \\t]*(?:[:=][ \\t]*|[ \\t]+))(?:["']([^"'\\r\\n]*)["']|([^\\s#,;{}]+))`, 'gmi');
const PLACEHOLDER = /^(?:<[^>]*>|\[redacted\]|redacted|masked|\*+|\.{2,}|null|undefined|\$\{?\w+\}?)$/i;
function secret(value) { return !!value && !PLACEHOLDER.test(value.trim()); }
const URI_VARIABLE_PAIR = /^\$\{[A-Z_][A-Z0-9_]*\}:\$\{[A-Z_][A-Z0-9_]*\}$/;
function printable(text) { return !text.includes('\0') && [...text.slice(0, 4096)].filter(c => c < ' ' && !'\r\n\t'.includes(c)).length < 4; }
function family(scheme) {
  if (['ss','ssr'].includes(scheme)) return 'shadowsocks';
  if (['wg','awg','amneziawg','vpn'].includes(scheme)) return 'wireguard-amnezia';
  if (scheme.startsWith('naive')) return 'naive';
  return scheme;
}
const KEYISH = /private.?key|preshared.?key|pre_shared_key|headerprotectionkey/i;

/** Локальный классификатор и маскировщик. Значения доступов заменяются на MASK,
 *  имена полей, хосты и структура сохраняются — исходники остаются читаемыми и чинимыми.
 *  Возвращает rule-names (никогда значения, пути или фрагменты) и masked-версию текста. */
export function detectVpnSecrets(value, options = {}) {
  const findings = new Map();
  const state = {
    limit: options.maxBytes ?? MAX_TEXT,
    total: 0, decodes: 0, maskedCount: 0,
    add: (kind, fam = 'credentials') => findings.set(`${kind}:${fam}`, { kind, family: fam }),
  };
  // Маскирование одной строки: секретные значения заменяются, остальной текст не меняется.
  function maskText(input, depth = 0) {
    const call = { changed: false };
    const flag = (kind, fam = 'credentials') => { state.add(kind, fam); call.changed = true; state.maskedCount += 1; };
    if (depth > 3) return { text: input, changed: false };
    state.total += Buffer.byteLength(input);
    if (state.total > state.limit) { state.add('scan-limit'); return { text: input, changed: false }; }
    let out = input.replace(/\\\//g, '/').replace(/%([0-9a-f]{2})/gi, (raw, hex) => { const n = parseInt(hex, 16); return n >= 32 && n <= 126 ? String.fromCharCode(n) : raw; });
    out = out.replace(URI, (whole, schemeRaw, body) => {
      const scheme = schemeRaw.toLowerCase();
      const at = body.lastIndexOf('@');
      if (at > 0) {
        const access = body.slice(0, at);
        if (secret(access) && !URI_VARIABLE_PAIR.test(access) && (!['http','https','ssh','socks4'].includes(scheme) || access.includes(':'))) {
          flag('authenticated-uri', family(scheme));
          return `${schemeRaw}://${MASK}${body.slice(at)}`;
        }
      }
      if (['vmess','ss','ssr','vpn','awg','amneziawg','wireguard','wg','openvpn','slipnet'].includes(scheme) && body.length >= 16 && secret(body)) {
        flag('encoded-configuration', family(scheme));
        return `${schemeRaw}://${MASK}`;
      }
      return whole;
    });
    out = out.replace(/[?&]((?:password|token|auth|key|secret|access_token)=)([^&#]+)/gi, (whole, key, value) => {
      if (!secret(value)) return whole;
      flag('uri-access-token');
      return `${key}${MASK}`;
    });
    out = out.replace(/(-----BEGIN [A-Z]+ PRIVATE KEY-----\s+)[A-Za-z0-9+/_=-]{12,}/g, (whole, head) => { flag('private-key'); return head + MASK; });
    out = out.replace(/(-----BEGIN OpenVPN Static key V1-----\s+)[A-Za-z0-9+/_=-]{12,}/gi, (whole, head) => { flag('openvpn-static-key', 'openvpn'); return head + MASK; });
    out = out.replace(/(<(?:key|tls-auth|tls-crypt|auth-user-pass)>\s*)[^<\s][\s\S]{8,}?(<\/(?:key|tls-auth|tls-crypt|auth-user-pass)>)/gi, (whole, open, close) => { flag('openvpn-inline-access', 'openvpn'); return open + MASK + close; });
    // Префикс Authorization обязателен: голые Basic/Bearer в исходниках — это код, не секрет.
    out = out.replace(/\b(Authorization\s*[:=]\s*(?:Basic|Bearer)\s+)[A-Za-z0-9+/_=.:-]{12,}/gi, (whole, head) => { flag('authorization'); return head + MASK; });
    const context = VPN_CONTEXT.test(out) || /\[Interface\]|\[Peer\]/i.test(out);
    out = out.replace(QUOTED_FIELD, (whole, quote, key, closeQuote, value) => {
      if (!secret(value) || !(context || KEYISH.test(key))) return whole;
      flag('configuration-access');
      return `${quote}${key}${quote}:${closeQuote}${MASK}${closeQuote}`;
    });
    out = out.replace(CONFIG_FIELD, (whole, pre, key, sep, quoted, bare) => {
      const value = quoted ?? bare;
      if (!secret(value) || !(context || KEYISH.test(key))) return whole;
      flag('configuration-access');
      return `${pre}${key}${sep}${MASK}`;
    });
    if (/["']add["']\s*:/.test(out)) {
      out = out.replace(/(["']id["']\s*:\s*["'])([0-9a-f]{8}-[0-9a-f-]{27,})(["'])/gi, (whole, head, id, tail) => { flag('vmess-id', 'vmess'); return head + MASK + tail; });
    }
    const compact = out.trim().replace(/\s/g, '');
    const tokens = compact.length >= 32 && /^[A-Za-z0-9+/_=-]+$/.test(compact) ? [compact] : out.match(/[A-Za-z0-9+/_-]{40,}={0,2}/g) ?? [];
    for (const encoded of tokens) {
      if (++state.decodes > 512) { state.add('scan-limit'); break; }
      if (encoded.length > state.limit) { state.add('scan-limit'); break; }
      try {
        const decoded = Buffer.from(encoded, 'base64').toString('utf8');
        if (!printable(decoded) || !/:\/\/|private.?key|password|\b(?:uuid|auth_str)\b|\[Interface\]/i.test(decoded)) continue;
        const inner = maskText(decoded, depth + 1);
        if (inner.changed) { out = out.replace(encoded, MASK); call.changed = true; }
      } catch { /* No payloads are ever logged. */ }
    }
    return { text: out, changed: call.changed };
  }
  function walk(node, depth = 0) {
    if (depth > 30) { state.add('scan-limit'); return null; }
    if (typeof node === 'string') { const result = maskText(node, depth); return result.changed ? result.text : null; }
    if (!node || typeof node !== 'object') return null;
    try {
      const serialized = JSON.stringify(node);
      if (typeof serialized === 'string') {
        const result = maskText(serialized, depth + 1);
        if (result.changed) return result.text;
      }
    } catch { state.add('scan-error'); }
    return null;
  }
  const masked = walk(value);
  return { blocked: findings.size > 0, findings: [...findings.values()], masked, maskedCount: state.maskedCount };
}

const READERS = new Set(['cat','tac','sed','head','tail','less','more','bat','awk','gawk','mawk','grep','egrep','fgrep','rg','ripgrep','strings','xxd','hexdump','od','base64','jq','yq','cut','paste','diff']);
function directReadArguments(command) {
  // Heredoc bodies are input to another program, not shell command names.
  const lines = []; let delimiter = null;
  for (const line of command.split('\n')) {
    if (delimiter) { if (line.trim() === delimiter) delimiter = null; continue; }
    lines.push(line);
    const marker = line.match(/<<-?\s*["']?([A-Za-z_][A-Za-z0-9_]*)["']?/);
    if (marker) delimiter = marker[1];
  }
  const commands = []; let words = [];
  const tokens = lines.join('\n').matchAll(/"([^"\n]*)"|'([^'\n]*)'|([;&|\n]+)|([^\s;&|]+)/g);
  for (const match of tokens) {
    if (match[3]) { if (words.length) commands.push(words); words = []; }
    else words.push(match[1] ?? match[2] ?? match[4]);
  }
  if (words.length) commands.push(words);
  return commands.flatMap(parts => {
    let index = 0;
    while (['then','do','exec','command','sudo'].includes(parts[index])) index++;
    const executable = path.basename(parts[index] ?? '');
    if (!READERS.has(executable)) return [];
    const args = parts.slice(index+1);
    if (['rg','grep','ripgrep'].includes(executable) && args.some(arg => ['--files','-l','--files-with-matches'].includes(arg))) return [];
    return args;
  });
}
function localFile(candidate, cwd) {
  if (typeof candidate !== 'string' || candidate.includes('\0') || candidate.length>8192) return null;
  let name=candidate;
  if(name.startsWith('file://')) {try{name=fileURLToPath(name);}catch{return null;}}
  if(name.startsWith('~/')) name=path.join(os.homedir(),name.slice(2));
  const resolved=path.resolve(cwd,name);
  try {return fs.statSync(resolved).isFile() ? resolved : null;}catch{return null;}
}
function envName(file) {
  const name=path.basename(file);
  return /^(?:\.env(?:\..*)?|.*\.env)$/.test(name) && !/\.env\.(?:example|sample|template)$/.test(name);
}
export function evaluateVpnHook(event) {
  // TODO(policy-by-client, 2026-11-24): разделить политику секретов по адресату вывода LLM:
  //   локальные модели (Pi, deepharness на линукс-боксе) — секреты РАЗРЕШЕНЫ (трафик не покидает машину);
  //   глобальные/облачные модели — маскировать. Механизм: флаг в privacy-hook-config.json
  //   (например "policy": {"local": "allow", "global": "mask"}) + определение клиента в bin.
  //   Пока не актуально: Pi и deepharness гоняют только локальные модели. Не забыть при подключении Pi к облачным моделям!
  const kind=event.hook_event_name;
  const denyPre = reason => ({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'deny',permissionDecisionReason:reason}});
  if (kind==='PostToolUse') {
    // Подмена вместо блока: секретные значения маскируются, остальной вывод доходит до модели.
    const response=event.tool_response ?? event.response ?? event.result;
    const text=typeof response==='string' ? response : JSON.stringify(response ?? '');
    const check=detectVpnSecrets(text);
    return check.masked ? {replacement:check.masked} : null;
  }
  if (kind!=='PreToolUse') return null;
  // Чтение исходников не блокируется: маскирование происходит на PostToolUse.
  // Денятся только чистые хранилища доступов, которым маскирование не помогает.
  const input=event.tool_input ?? event;
  const command=typeof input.command==='string' ? input.command : typeof input.cmd==='string' ? input.cmd : '';
  const tool=String(event.tool_name ?? '');
  const directRead=/(?:read|view_image|viewimage)/i.test(tool);
  const argumentsToRead=directReadArguments(command);
  const isReader=directRead || argumentsToRead.length>0;
  if(!isReader) return null;
  const files=new Set();
  const cwd=input.workdir ?? event.cwd ?? process.cwd();
  for(const candidate of [...(directRead?[input.file_path,input.path,...(Array.isArray(input.paths)?input.paths:[])]:[]),...argumentsToRead]) {
    const file=localFile(candidate,cwd);if(file) files.add(file);
  }
  for(const file of files) {
    if(envName(file)) return denyPre('VPN-SECRET-GUARD: содержимое файла окружения не передаётся Codex.');
    if(/\.(?:p12|pfx|key)$/i.test(file)) return denyPre('VPN-SECRET-GUARD: файл ключа или контейнер доступа не передаётся Codex.');
  }
  return null;
}
