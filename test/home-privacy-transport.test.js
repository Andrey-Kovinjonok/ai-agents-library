import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import { startPrivacyTransport } from '../src/home-privacy/transport.js';
import { validateConfig } from '../src/home-privacy/index.js';

const home = '/fixture/home';
const config = () => validateConfig({ emails: ['fixture@example.invalid'], user_segments: {}, home_mask: '~' });
async function fixture(run, { chatgptHttps = false } = {}) {
  const received = [];
  const upstream = http.createServer(async (req, res) => {
    const parts = []; for await (const chunk of req) parts.push(chunk);
    received.push({ path: req.url, headers: req.headers, value: parts.length ? JSON.parse(Buffer.concat(parts).toString()) : null });
    res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end('data: {"ok":true}\n\n');
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  let gateway;
  try {
    gateway = await startPrivacyTransport({ routes: { chatgpt: 'http://127.0.0.1:' + upstream.address().port + '/backend-api' }, config, home, env: { PATH: process.env.PATH, NO_PROXY: '*', no_proxy: '*' }, maxBytes: 4096, chatgptHttps });
    await run(gateway.routes.chatgpt, received, gateway);
  } finally {
    await gateway?.close();
    await new Promise(resolve => upstream.close(resolve));
  }
}
test('real curl transport replaces prompt and tool result before upstream, retaining authorization', () => fixture(async (base, received) => {
  const r = await fetch(base + '/codex/responses', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer fixture-token' }, body: JSON.stringify({ input: [{ role: 'user', text: home + '/work fixture@example.invalid Привет' }, { type: 'function_call_output', output: home + '/result' }], stream: true, n: 2 }) });
  assert.equal(r.status, 200); assert.equal(await r.text(), 'data: {"ok":true}\n\n');
  assert.equal(received.length, 1); assert.equal(received[0].headers.authorization, 'Bearer fixture-token');
  assert.equal(received[0].path, '/backend-api/codex/responses');
  assert.equal(JSON.stringify(received).includes(home), false);
  assert.equal(JSON.stringify(received).includes('fixture@example.invalid'), false);
  assert.equal(received[0].value.input[0].text, '~/work mail___@mail.com Привет'); assert.equal(received[0].value.stream, true);
}));
test('ChatGPT backend route keeps the Codex account discovery prefix', () => fixture(async (base, received) => {
  assert.ok(new URL(base).pathname.endsWith('/backend-api'));
  const response = await fetch(base + '/wham/accounts/check');
  assert.equal(response.status, 200);
  await response.text();
  assert.deepEqual(received.map(request => request.path), ['/backend-api/wham/accounts/check']);
}));
test('HTTPS ChatGPT route forwards account discovery and masks model input', () => fixture(async (base, received, gateway) => {
  const ca = fs.readFileSync(gateway.caPath);
  const request = (suffix, body) => new Promise((resolve, reject) => {
    const method = body ? 'POST' : 'GET';
    const req = https.request(base + suffix, { ca, method }, response => {
      response.resume();
      response.once('end', () => resolve(response.statusCode));
    });
    req.once('error', reject);
    req.end(body);
  });
  const plain = new URL(gateway.healthUrl);
  plain.pathname = new URL(base).pathname + '/wham/accounts/check';
  const blocked = await fetch(plain);
  assert.equal(blocked.status, 404);
  await blocked.text();
  assert.equal(await request('/wham/accounts/check'), 200);
  assert.equal(await request('/codex/responses', JSON.stringify({ text: home + '/work' })), 200);
  assert.deepEqual(received.map(({ path, value }) => [path, value]), [
    ['/backend-api/wham/accounts/check', null],
    ['/backend-api/codex/responses', { text: '~/work' }],
  ]);
}, { chatgptHttps: true }));
test('invalid, oversized and compressed requests never reach upstream', () => fixture(async (base, received) => {
  for (const [body, headers] of [['not json', {}], ['x'.repeat(5000), {}], ['{}', { 'content-encoding': 'gzip' }]]) {
    const r = await fetch(base + '/codex/responses', { method: 'POST', headers, body }); assert.equal(r.status, 400); await r.text();
  }
  assert.equal(received.length, 0);
}));
test('wrong capability cannot reach upstream', () => fixture(async (base, received) => {
  const r = await fetch(base.replace(/\/[a-f0-9]{48}\//, '/wrong/') + '/codex/responses'); assert.equal(r.status, 404); await r.text(); assert.equal(received.length, 0);
}));
test('rules reload each request; a failed reload never forwards the original', async () => {
  let calls = 0, forwarded = 0;
  const gateway = await startPrivacyTransport({ routes: { api: 'https://example.invalid/v1' }, home, config: () => { if (++calls > 1) throw new Error('fixture error'); return config(); }, forward: ({ body, response }) => { forwarded++; assert.equal(body.includes(Buffer.from(home)), false); response.end('{}'); } });
  try {
    for (const expected of [200, 400]) { const r = await fetch(gateway.routes.api + '/responses', { method: 'POST', body: JSON.stringify({ text: home }) }); assert.equal(r.status, expected); await r.text(); }
    assert.equal(forwarded, 1);
  } finally { await gateway.close(); }
});
