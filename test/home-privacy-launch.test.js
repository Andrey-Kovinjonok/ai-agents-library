import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import https from 'node:https';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { launchPrivateClient, codexRouting } from '../src/home-privacy/launch.js';
import { validateConfig, evaluatePrivacyEvent } from '../src/home-privacy/index.js';

const config = () => validateConfig({ emails: ['fixture@example.invalid'] });
test('separate Codex homes retain their own provider routes', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'private-profiles-'));
  try {
    for (const [name, endpoint] of [['first', 'https://first.invalid/v1'], ['second', 'https://second.invalid/v1']]) {
      const dir = path.join(home, name); fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, 'config.toml'), 'openai_base_url = ' + JSON.stringify(endpoint));
      assert.equal(codexRouting({ home, env: { CODEX_HOME: dir } }).routes.api, endpoint);
    }
    const custom = codexRouting({ home, env: {}, args: ['-c', 'model_provider="fixture"', '-c', 'model_providers.fixture.base_url="https://fixture.invalid/v1"'] });
    assert.equal(custom.routes.custom, 'https://fixture.invalid/v1');
    const builtIn = codexRouting({ home, env: {}, args: ['-c', 'model_providers.openai.base_url="https://fixture.invalid/v1"'] });
    assert.equal(builtIn.routes.custom, 'https://fixture.invalid/v1');
  } finally { fs.rmSync(home, { recursive: true }); }
});
test('launcher retains account and proxy, installs a live filter, closes it on child exit', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'private-launch-'));
  let health, caPath;
  try {
    const code = await launchPrivateClient({ client: 'codex', executable: '/fixture/client', home, config, args: ['exec', '--', 'fixture prompt'], env: { CODEX_HOME: home, HTTPS_PROXY: 'http://127.0.0.1:1234' }, spawnClient: (_executable, args, options) => {
      assert.equal(options.env.CODEX_HOME, home);
      assert.equal(options.env.HTTPS_PROXY, 'http://127.0.0.1:1234');
      assert.ok(options.env.NO_PROXY.includes('127.0.0.1'));
      assert.ok(args.indexOf('-c') < args.indexOf('--'));
      const route = args.find(arg => arg.startsWith('chatgpt_base_url='));
      const backend = new URL(JSON.parse(route.slice('chatgpt_base_url='.length)));
      assert.equal(backend.protocol, 'https:');
      assert.equal(backend.hostname, '127.0.0.1');
      assert.ok(backend.pathname.endsWith('/backend-api'));
      assert.match(options.env.OPENAI_BASE_URL, /^http:\/\/127\.0\.0\.1:\d+\/.+\/api$/);
      caPath = options.env.CODEX_CA_CERTIFICATE;
      const cert = fs.readFileSync(caPath);
      health = options.env.AGENT_PRIVACY_HEALTH_URL;
      const child = new EventEmitter(); child.kill = () => {};
      const request = ca => new Promise((resolve, reject) => {
        https.get(new URL('/unknown', backend), { ca }, response => {
          response.resume();
          response.once('end', () => resolve(response.statusCode));
        }).once('error', reject);
      });
      setImmediate(async () => {
        try {
          const r = await fetch(health);
          assert.equal(await r.text(), 'ready');
          await assert.rejects(request());
          assert.equal(await request(cert), 404);
        } finally { child.emit('exit', 0); }
      });
      return child;
    } });
    assert.equal(code, 0);
    await assert.rejects(fetch(health));
    assert.equal(fs.existsSync(caPath), false);
  } finally { fs.rmSync(home, { recursive: true }); }
});
test('Claude launch pins the previous upstream and keeps its isolated settings home', async () => {
  const code = await launchPrivateClient({ client: 'claude', executable: '/fixture/client', home: '/fixture/home', config, env: { ANTHROPIC_BASE_URL: 'https://fixture.invalid', CLAUDE_CONFIG_DIR: '/fixture/claude' }, spawnClient: (_executable, _args, options) => {
    assert.match(options.env.ANTHROPIC_BASE_URL, /^http:\/\/127\.0\.0\.1:/);
    assert.equal(options.env.CLAUDE_CONFIG_DIR, '/fixture/claude');
    const child = new EventEmitter(); child.kill = () => {}; setImmediate(() => child.emit('exit', 0)); return child;
  } });
  assert.equal(code, 0);
});
test('resumed ChatGPT profile sends model input to the protected ChatGPT endpoint', async () => {
  const received = [];
  const upstream = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received.push([req.url, JSON.parse(Buffer.concat(chunks))]);
    res.end('{}');
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'private-chatgpt-'));
  try {
    const executable = path.join(home, 'fixture-client');
    fs.writeFileSync(executable, '#!/bin/sh\n[ "$CODEX_HOME" = "${0%/*}" ] && [ "$1" = -c ] && [ "$2" = \'cli_auth_credentials_store="file"\' ] && [ "$3" = login ] && [ "$4" = status ] || exit 1\nprintf "%s\\n" "Logged in using ChatGPT" >&2\n', { mode: 0o700 });
    const args = ['-c', 'cli_auth_credentials_store="file"', 'resume', '-c', `chatgpt_base_url="http://127.0.0.1:${upstream.address().port}/backend-api"`];
    const code = await launchPrivateClient({ client: 'codex', executable, home, config, args,
      env: { CODEX_HOME: home, NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' },
      spawnClient: (_executable, childArgs, { env }) => {
        const modelArg = childArgs.find(arg => arg.startsWith('openai_base_url='));
        const model = JSON.parse(modelArg.slice('openai_base_url='.length));
        assert.match(model, /^https:\/\/127\.0\.0\.1:\d+\/.+\/backend-api\/codex$/);
        assert.equal(env.OPENAI_BASE_URL, model);
        const child = new EventEmitter(); child.kill = () => {};
        const req = https.request(model + '/responses', { ca: fs.readFileSync(env.CODEX_CA_CERTIFICATE), method: 'POST' }, res => {
          res.resume();
          res.once('end', () => child.emit('exit', res.statusCode === 200 ? 0 : 1));
        });
        req.once('error', () => child.emit('exit', 1));
        req.end(JSON.stringify({ text: 'fixture@example.invalid' }));
        return child;
      },
    });
    assert.equal(code, 0);
    assert.deepEqual(received, [['/backend-api/codex/responses', { text: 'mail___@mail.com' }]]);
  } finally {
    fs.rmSync(home, { recursive: true });
    await new Promise(resolve => upstream.close(resolve));
  }
});
test('protected prompt and ordinary results pass quietly while private settings remain denied', () => {
  const options = { config: config(), home: '/fixture/home', transportProtected: true };
  assert.equal(evaluatePrivacyEvent({ hook_event_name: 'UserPromptSubmit', prompt: 'fixture@example.invalid' }, options), null);
  assert.equal(evaluatePrivacyEvent({ hook_event_name: 'PostToolUse', tool_response: '/fixture/home/private' }, options), null);
  const file_path = '/fixture/.agents/' + ['privacy', 'hook', 'config.json'].join('-');
  assert.equal(evaluatePrivacyEvent({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path } }, options).blocked, true);
});
