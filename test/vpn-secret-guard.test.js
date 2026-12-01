import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectVpnSecrets, evaluateVpnHook } from '../src/vpn-secrets/index.js';

const MASK = '*******';
const credential = () => crypto.randomBytes(24).toString('base64url');
const link = (scheme, access = credential()) => `${scheme}://${access}@vpn.invalid:443`;
const maskOf = value => detectVpnSecrets(value).masked;

for (const scheme of ['vless','trojan','hysteria','hysteria2','hy2','tuic','anytls','juicity','snell','mieru','trusttunnel','awg','amneziawg','wireguard']) {
  test(`masks ${scheme} credentials keeping the host visible`, () => {
    const access = credential(), text = link(scheme, access);
    const result = detectVpnSecrets(text);
    assert.equal(result.blocked, true);
    assert.ok(result.masked.includes(`${MASK}@vpn.invalid:443`), result.masked);
    assert.ok(!result.masked.includes(access));
    assert.equal(JSON.stringify(result).includes(access), false);
  });
}
for (const scheme of ['naive+https','naive+quic','ssh','socks5','socks5h','https','http']) {
  test(`masks authenticated ${scheme} userinfo`, () => {
    const password = credential(), text = link(scheme, `user:${password}`);
    const masked = maskOf(text);
    assert.ok(masked.includes(`${scheme}://${MASK}@vpn.invalid:443`), masked);
    assert.ok(!masked.includes(password));
  });
}
test('VMess payload, SSR and Base64 subscriptions are masked in place', () => {
  const id = crypto.randomUUID();
  const vmess = 'vmess://' + Buffer.from(JSON.stringify({ add: 'vpn.invalid', port: 443, id })).toString('base64');
  const ssr = 'ssr://' + Buffer.from(`vpn.invalid:443:origin:aes-256-cfb:plain:${Buffer.from(credential()).toString('base64')}/`).toString('base64url');
  const subscription = Buffer.from(link('vless')).toString('base64');
  for (const value of [vmess, ssr, subscription]) {
    const masked = maskOf(value);
    assert.ok(masked.includes(MASK), masked);
    assert.ok(!/[A-Za-z0-9+/_-]{40,}/.test(masked), 'encoded payload must not survive: ' + masked);
  }
  assert.ok(!maskOf(vmess).includes(id));
});
test('legacy Shadowsocks full Base64 configuration is masked', () => {
  const encoded = Buffer.from(`aes-256-cfb:${credential()}@vpn.invalid:443`).toString('base64');
  const masked = maskOf('ss://' + encoded);
  assert.ok(masked.includes(MASK) && !masked.includes(encoded), masked);
});
test('Shadowsocks 2022 key configuration is masked with the key name kept', () => {
  const password = credential();
  const masked = maskOf({ type: 'shadowsocks', method: '2022-blake3-aes-128-gcm', password });
  assert.ok(masked.includes('"password":"' + MASK + '"') && masked.includes('2022-blake3-aes-128-gcm'), masked);
  assert.ok(!masked.includes(password));
});
test('SlipNet configs are masked per format and plain names stay readable', () => {
  const password = credential();
  const slipnet = 'slipnet://' + Buffer.from(JSON.stringify({ server: 'dns.vpn.invalid', password, resolver: '1.1.1.1:53' })).toString('base64');
  const encodedMasked = maskOf(slipnet);
  assert.ok(encodedMasked.includes(MASK) && !encodedMasked.includes('dns.vpn.invalid'));
  assert.ok(maskOf(link('slipnet', `user:${password}`)).includes(MASK));
  for (const [text, marker] of [
    [`slipnet profile\npassword: ${password}`, 'password: ' + MASK],
    [JSON.stringify({ type: 'slipnet', password }), `"password":"${MASK}"`],
    [`type slipnet\noption password '${password}'`, 'option password ' + MASK],
  ]) {
    const masked = maskOf(text);
    assert.ok(masked.includes(marker) && !masked.includes(password), masked);
  }
  assert.equal(detectVpnSecrets('SlipNet is a DNS tunnel protocol name with no credentials').masked, null);
});
test('Shadowsocks encoded credentials and percent-encoded links are masked', () => {
  const password = credential();
  const ss = 'ss://' + Buffer.from(`aes-256-gcm:${password}`).toString('base64url') + '@vpn.invalid:443';
  const masked = maskOf(ss);
  assert.ok(masked.includes(MASK) && !masked.includes(password), masked);
  assert.ok(maskOf(encodeURIComponent(link('trojan'))).includes(MASK));
});
for (const version of ['1','1.5','2','3','3.1']) {
  test(`AmneziaWG ${version} private key is masked with the key name kept`, () => {
    const key = crypto.randomBytes(32).toString('base64');
    const masked = maskOf(`# AmneziaWG ${version}\n[Interface]\nPrivateKey = ${key}`);
    assert.ok(masked.includes('PrivateKey = ') && masked.includes(MASK), masked);
    assert.ok(!masked.includes(key));
  });
}
test('private keys, OpenVPN static keys and opaque bundles are masked, headers stay', () => {
  for (const [value, marker] of [
    ['-----BEGIN OPENSSH PRIVATE KEY-----\n' + credential(), '-----BEGIN OPENSSH PRIVATE KEY-----'],
    ['-----BEGIN OpenVPN Static key V1-----\n' + credential(), '-----BEGIN OpenVPN Static key V1-----'],
    ['vpn://' + credential(), 'vpn://'],
  ]) {
    const masked = maskOf(value);
    assert.ok(masked.includes(marker) && masked.includes(MASK), masked);
  }
});
for (const tag of ['key','tls-auth','tls-crypt','auth-user-pass']) {
  test(`OpenVPN inline ${tag} is masked with tags kept`, () => {
    const masked = maskOf(`<${tag}>\n${credential()}\n</${tag}>`);
    assert.ok(masked.includes(`<${tag}>`) && masked.includes(`</${tag}>`) && masked.includes(MASK), masked);
  });
}
test('structured JSON, YAML and UCI access values keep keys and mask values', () => {
  const password = credential();
  for (const [text, marker] of [
    [JSON.stringify({ type: 'vless', uuid: crypto.randomUUID() }), '"uuid":"' + MASK + '"'],
    [JSON.stringify({ type: 'hysteria2', password }), `"password":"${MASK}"`],
    [`type: trojan\npassword: ${password}`, 'password: ' + MASK],
    [`config interface 'awg'\noption private_key '${crypto.randomBytes(32).toString('base64')}'`, 'option private_key ' + MASK],
  ]) {
    const masked = maskOf(text);
    assert.ok(masked.includes(marker) && !masked.includes(password), masked);
  }
});
test('Authorization headers are masked; bare Basic/Bearer words in source stay readable', () => {
  const token = credential();
  const masked = maskOf(`curl -H "Authorization: Bearer ${token}" https://api.vpn.invalid/x`);
  assert.ok(masked.includes('Bearer ' + MASK) && !masked.includes(token), masked);
  assert.equal(detectVpnSecrets(`const header = "Basic " + ${JSON.stringify(token)};`).masked, null);
});
test('protocol names, public URLs, source code and templates stay readable without masking', () => {
  const source = [
    'const config = { log: false };',
    'const username = config.proxy.authentication.username;',
    'const password = config.proxy.authentication.password;',
    'return { authCredentials: { username, password } };',
    'fetch("https://webbrowsertools.com/ip-address/")',
  ].join('\n');
  for (const value of [
    'VLESS VMess Shadowsocks Trojan Hysteria Naive AmneziaWG 3.1',
    '{"hysteria2":1040,"working":2}',
    'https://github.com/owner/repo',
    source,
    'const template = { password: "<your-password>", token: "${TOKEN}", secret: null };',
    '{"type":"hysteria2","password":"<redacted>"}',
  ]) assert.equal(detectVpnSecrets(value).masked, null, value);
});
test('oversized content is passed through instead of blocked, with a scan-limit finding', () => {
  const result = detectVpnSecrets('x'.repeat(10000), { maxBytes: 100 });
  assert.equal(result.masked, null);
  assert.ok(result.findings.some(finding => finding.kind === 'scan-limit'));
});
test('PostToolUse returns masked replacement instead of blocking, without echoing the secret', () => {
  const value = link('vless');
  const result = evaluateVpnHook({ hook_event_name: 'PostToolUse', tool_response: { output: value } });
  assert.ok(!('decision' in result), 'blocking is retired');
  assert.ok(typeof result.replacement === 'string' && result.replacement.includes(`${MASK}@vpn.invalid:443`), result.replacement);
  assert.equal(JSON.stringify(result).includes(value), false);
});
test('nested MCP results keep structure with masked values', () => {
  const value = link('trojan');
  const result = evaluateVpnHook({ hook_event_name: 'PostToolUse', tool_response: { content: [{ type: 'text', text: JSON.stringify({ result: value }) }] } });
  const serialized = JSON.stringify(result.replacement);
  assert.ok(serialized.includes(MASK) && !serialized.includes(value), serialized);
});
test('safe statistics produce no output', () => {
  assert.equal(evaluateVpnHook({ hook_event_name: 'PostToolUse', tool_response: { output: 'checked=1 working=0' } }), null);
});
test('proxy URI templates allow two variable references, but protect actual credentials', () => {
  const uri = access => `socks5://${access}@router.invalid:1080`;
  assert.equal(detectVpnSecrets(uri('${PETLYA_USER}:${PETLYA_PASSWORD}')).blocked, false);
  for (const access of ['${PETLYA_USER}:pw', 'zone-us:pw']) {
    assert.equal(detectVpnSecrets(uri(access)).blocked, true);
  }
});
test('env files and key containers stay denied; source files are allowed for viewing', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vpn-guard-test-'));
  try {
    const connections = path.join(directory, 'connections.txt');
    fs.writeFileSync(connections, link('vless'));
    const source = path.join(directory, 'proxy.js');
    fs.writeFileSync(source, 'const password = config.proxy.authentication.password;\nfetch("https://vpn.invalid:443");');
    fs.writeFileSync(path.join(directory, '.env'), 'PASSWORD=1');
    assert.equal(evaluateVpnHook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: `cat '${path.join(directory, '.env')}'` }, cwd: directory }).hookSpecificOutput.permissionDecision, 'deny');
    fs.writeFileSync(path.join(directory, 'access.key'), 'key-data');
    assert.equal(evaluateVpnHook({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: path.join(directory, 'access.key') } }).hookSpecificOutput.permissionDecision, 'deny');
    assert.equal(evaluateVpnHook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: `sed -n '1,50p' '${connections}'` }, cwd: directory }), null);
    assert.equal(evaluateVpnHook({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: source }, cwd: directory }), null);
    assert.equal(evaluateVpnHook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: `node checker.js --config '${connections}'` }, cwd: directory }), null);
  } finally { fs.rmSync(directory, { recursive: true }); }
});
for (const scheme of ['shadowtls','naive','naive+http','socks4','socks','openvpn','wg']) {
  test(`masks additional scheme ${scheme}`, () => {
    const password = credential(), masked = maskOf(link(scheme, `user:${password}`));
    assert.ok(masked.includes(MASK) && !masked.includes(password), masked);
  });
}
test('escaped JSON credentials in nested results are masked', () => {
  const value = link('trojan');
  assert.ok(maskOf(value.replaceAll('/', '\\/')).includes(MASK));
});
test('library public exports expose the shared detector', async () => {
  const root = await import('ai-agents-library');
  const subpath = await import('ai-agents-library/vpn-secrets');
  assert.equal(root.detectVpnSecrets, detectVpnSecrets);
  assert.equal(subpath.evaluateVpnHook, evaluateVpnHook);
});
test('program words and unrelated program arguments are not direct file reads', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vpn-guard-shell-'));
  try {
    const privateFile = path.join(directory, 'access.key'); fs.writeFileSync(privateFile, link('trojan'));
    const safeFile = path.join(directory, 'safe.txt'); fs.writeFileSync(safeFile, 'safe text');
    for (const command of [`ssh -i '${privateFile}' host 'lua -' <<'LUA'\nlocal head,body = 1,2\nLUA`, `cat '${safeFile}'; node checker.js --config '${privateFile}'`, `node -e 'const head = 1' -- '${privateFile}'`]) {
      assert.equal(evaluateVpnHook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: directory }), null);
    }
    for (const command of [`cat '${privateFile}'`, `node checker.js; head '${privateFile}'`]) {
      assert.equal(evaluateVpnHook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: directory }).hookSpecificOutput.permissionDecision, 'deny');
    }
  } finally { fs.rmSync(directory, { recursive: true }); }
});
