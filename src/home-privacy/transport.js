import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as zlib from 'node:zlib';
import { execFileSync, spawn } from 'node:child_process';
import { loadConfig, maskSensitive } from './index.js';

export function redactValue(value, config, home) {
  if (typeof value === 'string') return maskSensitive(value, config, home);
  if (Array.isArray(value)) return value.map(item => redactValue(item, config, home));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [maskSensitive(key, config, home), redactValue(item, config, home)]));
  return value;
}
const quote = value => '"' + String(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\r', '\\r').replaceAll('\n', '\\n') + '"';
const hop = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'keep-alive', 'upgrade', 'proxy-authorization', 'proxy-connection', 'te', 'trailer']);

// Auth headers use a private pipe, not process arguments. curl inherits the
// selected account's existing HTTP/SOCKS routing and cannot fall back directly.
export function curlForward({ url, method, headers, body, response, env = process.env }) {
  let options = 'url = ' + quote(url.href) + '\n';
  for (const [name, value] of Object.entries(headers)) {
    if (hop.has(name.toLowerCase()) || value == null) continue;
    for (const item of Array.isArray(value) ? value : [value]) options += 'header = ' + quote(name + ': ' + item) + '\n';
  }
  options += 'header = ' + quote('Content-Length: ' + body.length) + '\n';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pfwd-'));
  const configPath = path.join(dir, 'curl.cfg');
  fs.writeFileSync(configPath, options, { mode: 0o600 });
  const cleanup = () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } };
  // --include keeps headers and body on one stdout stream: /dev/fd pipes do not
  // survive a Linux reopen through /proc/self/fd (macOS fdescfs duplicates them).
  const child = spawn('/usr/bin/curl', ['--silent', '--include', '--no-buffer', '--suppress-connect-headers', '--connect-timeout', '30', '--request', method, '--config', configPath, ...(body.length ? ['--data-binary', '@-'] : [])], { stdio: ['pipe', 'pipe', 'pipe'], env });
  child.stdin.on('error', () => {});
  child.stdin.end(body);
  let stderrTail = ''; child.stderr.on('data', e => { stderrTail = (stderrTail + e).slice(-400); });
  let head = Buffer.alloc(0), ready = false;
  const failed = () => {
    cleanup();
    if (response.writableEnded) return;
    if (!response.headersSent) {
      response.writeHead(502, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'Local request failed', curl: stderrTail }));
    } else response.end();
  };
  child.stdout.on('data', chunk => {
    if (ready) { response.write(chunk); return; }
    head = Buffer.concat([head, chunk]);
    const end = head.indexOf('\r\n\r\n');
    if (end < 0) { if (head.length > 65536) { child.kill(); failed(); } return; }
    const lines = head.subarray(0, end).toString('latin1').split('\r\n');
    const rest = head.subarray(end + 4); head = Buffer.alloc(0);
    const status = Number(lines.shift()?.split(' ')[1]);
    if (status >= 100 && status < 200) return;
    if (!(status >= 200 && status <= 599)) { child.kill(); failed(); return; }
    const resultHeaders = {};
    for (const line of lines) {
      const colon = line.indexOf(':'); if (colon < 0) continue;
      const name = line.slice(0, colon).toLowerCase(), value = line.slice(colon + 1).trim();
      if (hop.has(name)) continue;
      if (name === 'set-cookie') (resultHeaders[name] ??= []).push(value); else resultHeaders[name] = value;
    }
    response.writeHead(status, resultHeaders); ready = true;
    if (rest.length) response.write(rest);
  });
  child.on('error', failed);
  child.on('close', code => {
    cleanup();
    if (response.writableEnded) return;
    if (code !== 0 || !ready) {
      if (!response.headersSent) {
        response.writeHead(502, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: 'Local request failed', curl: stderrTail }));
      } else response.end();
    } else if (!response.writableEnded) response.end();
  });
  response.on('close', () => { if (!child.killed) child.kill(); });
}

function createLoopbackCertificate(env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'privacy-tls-'));
  const caPath = path.join(dir, 'ca.pem');
  const dispose = () => fs.rmSync(dir, { recursive: true, force: true });
  const run = args => execFileSync('/usr/bin/openssl', args, { cwd: dir, stdio: 'ignore' });
  try {
    fs.writeFileSync(path.join(dir, 'req.cnf'), [
      '[req]', 'distinguished_name=dn', '[dn]', '[ca]',
      'basicConstraints=critical,CA:TRUE,pathlen:0', 'keyUsage=critical,keyCertSign',
      '[server]', 'basicConstraints=critical,CA:FALSE', 'keyUsage=critical,digitalSignature,keyEncipherment',
      'extendedKeyUsage=serverAuth', 'subjectAltName=IP:127.0.0.1',
    ].join('\n'));
    run(['req', '-config', 'req.cnf', '-extensions', 'ca', '-x509', '-sha256', '-newkey', 'rsa:2048', '-nodes', '-days', '90', '-subj', '/CN=Codex Local Privacy CA', '-keyout', 'ca.key', '-out', 'ca.pem']);
    run(['req', '-config', 'req.cnf', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=127.0.0.1', '-keyout', 'server.key', '-out', 'server.csr']);
    run(['x509', '-req', '-in', 'server.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-set_serial', '1', '-days', '90', '-sha256', '-extfile', 'req.cnf', '-extensions', 'server', '-out', 'server.pem']);
    const key = fs.readFileSync(path.join(dir, 'server.key'));
    const cert = fs.readFileSync(path.join(dir, 'server.pem'));
    for (const file of ['ca.key', 'server.key', 'server.csr', 'server.pem', 'req.cnf']) fs.unlinkSync(path.join(dir, file));
    const inherited = env.CODEX_CA_CERTIFICATE || env.SSL_CERT_FILE;
    if (inherited) {
      fs.appendFileSync(caPath, '\n');
      fs.appendFileSync(caPath, fs.readFileSync(inherited));
    }
    return { key, cert, caPath, dispose };
  } catch {
    dispose();
    throw new Error('Could not prepare the local HTTPS privacy filter');
  }
}

export async function startPrivacyTransport({ routes, config = loadConfig, home, env = process.env, chatgptHttps = false, maxBytes = 32 * 1024 * 1024, forward = curlForward } = {}) {
  if (!routes || !Object.keys(routes).length) throw new Error('Missing routes');
  const pinned = Object.fromEntries(Object.entries(routes).map(([name, value]) => {
    const url = new URL(value);
    if (!/^[a-z]+$/.test(name) || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('Invalid route');
    return [name, url];
  }));
  // Codex selects the ChatGPT account API when its base URL contains /backend-api.
  const chatgptMount = pinned.chatgpt?.pathname.replace(/\/$/, '').endsWith('/backend-api')
    ? '/backend-api' : '';
  const capability = crypto.randomBytes(24).toString('hex');
  const handle = async (request, response) => {
    try {
      if (request.method === 'GET' && request.url === '/' + capability + '/health') { response.end('ready'); return; }
      const match = request.url?.match(new RegExp('^/' + capability + '/([a-z]+)(/.*)?$'));
      if (!match || !pinned[match[1]] || (chatgptHttps && (match[1] === 'chatgpt') !== Boolean(request.socket.encrypted))) {
        response.writeHead(404); response.end(); return;
      }
      const upstream = pinned[match[1]];
      let suffix = match[2] ?? '/';
      if (match[1] === 'chatgpt' && chatgptMount) {
        if (suffix !== chatgptMount && !suffix.startsWith(chatgptMount + '/')) {
          response.writeHead(404); response.end(); return;
        }
        suffix = suffix.slice(chatgptMount.length) || '/';
      }
      if (suffix.includes('..') || /%2e|%2f|%5c/i.test(suffix)) throw new Error('Invalid path');
      const url = new URL(upstream.href.replace(/\/$/, '') + suffix);
      if (url.origin !== upstream.origin) throw new Error('Invalid origin');
      const encoding = request.headers['content-encoding'];
      let size = 0; const chunks = [];
      for await (const chunk of request) { size += chunk.length; if (size > maxBytes) throw new Error('Request too large'); chunks.push(chunk); }
      let body = Buffer.concat(chunks);
      if (encoding && encoding !== 'identity') {
        const decode = { gzip: zlib.gunzipSync, deflate: zlib.inflateSync, br: zlib.brotliDecompressSync, zstd: zlib.zstdDecompressSync }[encoding];
        if (!decode) throw new Error('Unsupported encoding');
        body = decode(body, { maxOutputLength: maxBytes });
      }
      if (body.length) body = Buffer.from(JSON.stringify(redactValue(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)), config(), home)));
      const headers = { ...request.headers }; delete headers['content-encoding'];
      forward({ url, method: request.method, headers, body, response, env });
    } catch {
      if (!response.headersSent) response.writeHead(400, { 'content-type': 'application/json' });
      response.end('{"error":"Request was not forwarded"}');
    }
  };
  const server = http.createServer(handle);
  const tls = chatgptHttps && pinned.chatgpt ? createLoopbackCertificate(env) : null;
  const servers = [server];
  const close = async () => {
    try {
      await Promise.all(servers.map(listener => new Promise(resolve => {
        listener.close(resolve);
        listener.closeAllConnections();
      })));
    } finally { tls?.dispose(); }
  };
  try {
    const secureServer = tls && https.createServer({ key: tls.key, cert: tls.cert }, handle);
    if (secureServer) servers.push(secureServer);
    for (const listener of servers) {
      listener.on('upgrade', (_request, socket) => socket.destroy());
      await new Promise((resolve, reject) => {
        listener.once('error', reject);
        listener.listen(0, '127.0.0.1', resolve);
      });
    }
    const base = 'http://127.0.0.1:' + server.address().port + '/' + capability;
    const secureBase = secureServer ? 'https://127.0.0.1:' + secureServer.address().port + '/' + capability : base;
    const localRoutes = Object.fromEntries(Object.keys(pinned).map(name => [
      name, name === 'chatgpt' ? secureBase + '/chatgpt' + chatgptMount : base + '/' + name,
    ]));
    return { healthUrl: base + '/health', routes: localRoutes, caPath: tls?.caPath, close };
  } catch (error) {
    await close();
    throw error;
  }
}
