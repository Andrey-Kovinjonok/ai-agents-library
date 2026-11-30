import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { launchPrivateClient } from '../src/home-privacy/launch.js';
import { validateConfig } from '../src/home-privacy/index.js';

const fixtures = { home: '/fixture/private-home', email: 'fixture@example.invalid' };
const config = () => validateConfig({ emails: [fixtures.email], user_segments: { [fixtures.home]: '~' } });
function replyCodex(res) {
  const item = { id: 'msg_fixture', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'OK', annotations: [] }] };
  const response = { id: 'resp_fixture', object: 'response', created_at: 1, status: 'completed', model: 'gpt-5.1-codex-mini', output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } };
  const events = [{ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } }, { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } }, { type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: 'OK' }, { type: 'response.output_item.done', output_index: 0, item }, { type: 'response.completed', response }];
  res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(events.map(event => 'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n').join(''));
}
function replyClaude(res) {
  const events = [{ type: 'message_start', message: { id: 'msg_fixture', type: 'message', role: 'assistant', model: 'claude-sonnet-4-6', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } }, { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }, { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK' } }, { type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } }, { type: 'message_stop' }];
  res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(events.map(event => 'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n').join(''));
}
for (const mode of ['codex', 'codex-chatgpt', 'claude']) test('real ' + mode + ' sends only masked fixture text', { timeout: 45000 }, async t => {
  const client = mode.startsWith('codex') ? 'codex' : 'claude';
  const executable = client === 'codex' ? '/opt/homebrew/bin/codex' : path.join(os.homedir(), '.local/share/claude/versions/2.1.278');
  if (!fs.existsSync(executable)) { t.skip('Client binary unavailable'); return; }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'private-real-client-'));
  let requests = [], output = '', diagnostics = '', child;
  fs.mkdirSync(path.join(home, '.codex')); fs.mkdirSync(path.join(home, '.claude'));
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks).toString();
    if (body) requests.push(body);
    if (req.url.includes('count_tokens')) { res.setHeader('content-type', 'application/json'); res.end('{"input_tokens":1}'); }
    else if (req.url.includes('/responses')) replyCodex(res);
    else if (req.url.includes('/messages')) replyClaude(res);
    else { res.setHeader('content-type', 'application/json'); res.end('{}'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const env = { PATH: process.env.PATH, HOME: home, CODEX_HOME: path.join(home, '.codex'), CLAUDE_CONFIG_DIR: path.join(home, '.claude'), TERM: 'dumb', NO_PROXY: '*', no_proxy: '*', OPENAI_API_KEY: 'fixture-key', ANTHROPIC_AUTH_TOKEN: 'fixture-key', OPENAI_BASE_URL: origin + '/v1', ANTHROPIC_BASE_URL: origin, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1' };
  if (mode === 'codex-chatgpt') {
    delete env.OPENAI_API_KEY;
    const claims = { exp: 4102444800, sub: 'fixture-user', 'https://api.openai.com/auth': { chatgpt_account_id: 'fixture-account', chatgpt_plan_type: 'plus', user_id: 'fixture-user' } };
    const jwt = Buffer.from('{}').toString('base64url') + '.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.fixture';
    fs.writeFileSync(path.join(home, '.codex/auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { id_token: jwt, access_token: jwt, refresh_token: 'fixture-refresh', account_id: 'fixture-account' }, last_refresh: new Date().toISOString() }));
    fs.writeFileSync(path.join(home, '.codex/config.toml'), 'chatgpt_base_url=' + JSON.stringify(origin + '/backend-api'));
  }
  const prompt = 'Say OK. Fixture path ' + fixtures.home + '/file; fixture email ' + fixtures.email;
  const args = client === 'codex' ? ['exec', '--skip-git-repo-check', '--ephemeral', '-c', 'model="gpt-5.1-codex-mini"', '-c', 'analytics.enabled=false', '-c', 'features.daemon_auto_start=false', prompt] : ['--print', '--no-session-persistence', '--model', 'sonnet', prompt];
  const timeout = setTimeout(() => child?.kill('SIGKILL'), 35000);
  try {
    const code = await launchPrivateClient({ client, executable, args, env, home, config, spawnClient: (file, argv, options) => { child = spawn(file, argv, { ...options, cwd: home, stdio: ['ignore', 'pipe', 'pipe'] }); child.stdout.on('data', c => { output += c; }); child.stderr.on('data', c => { if (diagnostics.length < 3000) diagnostics += c; }); return child; } });
    assert.equal(code, 0, 'Client exit code ' + code + '; requests=' + requests.length + '; ' + diagnostics.split(os.homedir()).join('~').slice(0,1500));
    assert.ok(requests.length > 0, 'No model request observed');
    assert.equal(requests.some(body => body.includes(fixtures.home) || body.includes(fixtures.email)), false);
    assert.ok(requests.some(body => body.includes('mail___@mail.com') && body.includes('~/file')));
    assert.ok(output.includes('OK'));
  } finally { clearTimeout(timeout); child?.kill(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); fs.rmSync(home, { recursive: true }); }
});
