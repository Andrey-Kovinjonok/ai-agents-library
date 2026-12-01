import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { evaluatePrivacyEvent, validateConfig, loadConfig } from '../src/home-privacy/index.js';

const config = { emails: ['private@example.invalid'], user_segments: { '/Users/example-user': '~' }, home_mask: '~' };
const evaluate = event => evaluatePrivacyEvent(event, { config: validateConfig(config), home: '/Users/example-user' });
test('API keys are masked in tool output without changing input or empty keys', () => {
  const source = { output: '{"apiKey":"fixture-secret", "api_key":"escaped\\\"secret", "name":"GLM"}', nested: [{ APIKEY: 'fixture-key', apiKey: '' }] };
  const before = JSON.stringify(source);
  const result = evaluate({ hook_event_name: 'PostToolUse', tool_response: source });
  assert.deepEqual(result.replacement, { output: '{"apiKey":"***", "api_key":"***", "name":"GLM"}', nested: [{ APIKEY: '***', apiKey: '' }] });
  assert.equal(JSON.stringify(source), before);
  assert.equal(evaluate({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'echo \'{"apiKey":"fixture-secret"}\'' } }), null);
});
test('ordinary prompts pass, configured mail and home paths are blocked without reflection', () => {
  assert.equal(evaluate({ hook_event_name: 'UserPromptSubmit', prompt: 'run tests' }), null);
  for (const prompt of ['private@example.invalid', '/Users/example-user/file']) {
    const result = evaluate({ hook_event_name: 'UserPromptSubmit', prompt });
    assert.equal(result.blocked, true);
    assert.equal(JSON.stringify(result).includes(prompt), false);
  }
});
test('a public probe tests real client blocking without personal values', () => {
  assert.equal(evaluate({ hook_event_name: 'UserPromptSubmit', prompt: 'PRIVACY_HOOK_TEST' }).blocked, true);
});
test('bash-mode user commands are blocked regardless of content, plain text still passes', () => {
  for (const prompt of ['! echo hi', '!ls -la', '  ! cat config.json']) {
    const result = evaluate({ hook_event_name: 'UserPromptSubmit', prompt });
    assert.equal(result.blocked, true, prompt);
    assert.match(result.reason, /терминале/);
  }
  assert.equal(evaluate({ hook_event_name: 'UserPromptSubmit', prompt: 'а почему восклицание ! в bash значит историю?' }), null);
});
test('invalid events and missing prompts cannot silently allow submission', () => {
  for (const event of [null, {}, { hook_event_name: 'UserPromptSubmit' }, { hook_event_name: 'UserPromptSubmit', prompt: {} }]) assert.throws(() => evaluate(event));
});
test('configuration requires correct types and useful replacements', () => {
  for (const invalid of [null, [], {}, { emails: 'wrong' }, { emails: [42] },
    { ...config, user_segments: [] }, { ...config, home_mask: '/Users/example-user' },
    { ...config, email_mask: 'private@example.invalid' },
    { ...config, user_segments: { example: 'example' } }]) assert.throws(() => validateConfig(invalid));
  assert.ok(validateConfig(config));
});
test('both clients Stop payloads and repeated Stop events cannot leak', () => {
  for (const stop_hook_active of [false, true]) assert.equal(evaluate({ hook_event_name: 'Stop', last_assistant_message: 'private@example.invalid', stop_hook_active }).blocked, true);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'privacy-transcript-'));
  try {
    const file = path.join(dir, 'transcript.jsonl');
    for (const row of [
      { type: 'assistant', message: { content: [{ type: 'text', text: 'private@example.invalid' }] } },
      { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'private@example.invalid' }] } },
    ]) {
      fs.writeFileSync(file, JSON.stringify(row) + '\n');
      const result = evaluate({ hook_event_name: 'Stop', transcript_path: file });
      assert.equal(result.blocked, true);
      assert.equal(JSON.stringify(result).includes('private@example.invalid'), false);
    }
  } finally { fs.rmSync(dir, { recursive: true }); }
});
test('tool outputs are masked, file-name listings remain available', () => {
  const result = evaluate({ hook_event_name: 'PostToolUse', tool_response: { output: 'private@example.invalid /Users/example-user/src' } });
  assert.deepEqual(result.replacement, { output: 'mail___@mail.com ~/src' });
  assert.equal(JSON.stringify(result).includes('private@example.invalid'), false);
  assert.equal(JSON.stringify(result).includes('/Users/example-user'), false);
  assert.equal(evaluate({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'rg --files ~/.codex-shared' } }), null);
});
test('Claude receives masked tool output even with the request filter active', () => {
  const result = evaluatePrivacyEvent({
    hook_event_name: 'PostToolUse',
    tool_response: { output: '/Users/example-user/src private@example.invalid', count: 1 },
  }, { config: validateConfig(config), home: '/Users/example-user', transportProtected: true, client: 'claude' });
  assert.deepEqual(result, { replacement: { output: '~/src mail___@mail.com', count: 1 } });
});

test('private settings cannot be read through direct tools, shell or interpreters', () => {
  const file = '/Users/example-user/.codex-shared/privacy-emails';
  for (const tool_input of [{ file_path: file }, { command: `cat '${file}'` },
    { command: `jq . '${file}'` }, { command: `node -e 'require("fs").readFileSync("${file}")'` },
    { command: `cat < '${file}'` }, { command: 'cat ~/.claude/settings.json' },
    { cmd: 'cat ~/.codex-codex_env_2/hooks.json' },
    { command: 'rg --hidden --no-ignore emails ~/.codex-shared' }]) {
    const result = evaluate({ hook_event_name: 'PreToolUse', tool_name: tool_input.file_path ? 'Read' : 'Bash', tool_input });
    assert.equal(result?.blocked, true, JSON.stringify(tool_input));
  }
});
test('direct reads distinguish private settings from a home path spelling', () => {
  for (const prefix of ['~', '/Users/example-user']) {
    const read = file_path => evaluate({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path } });
    assert.equal(read(prefix + '/.claude/hooks/example.js'), null);
    const result = read(prefix + '/.claude/settings.json');
    assert.equal(result.blocked, true);
    assert.match(result.reason, /закрытого файла/);
    assert.doesNotMatch(result.reason, /example-user|Используйте ~/);
  }
});

test('relative settings paths and wildcard reads are denied', () => {
  for (const tool_input of [{ file_path: 'settings.json' }, { command: 'cat settings.json' }, { command: 'cat ~/.codex-shared/*' }]) {
    assert.equal(evaluate({ hook_event_name: 'PreToolUse', cwd: '/Users/example-user/.claude', tool_name: tool_input.file_path ? 'Read' : 'Bash', tool_input }).blocked, true);
  }
});
test('environment files and symbolic links to protected files cannot be read', () => {
  for (const file_path of ['.env', '.env.production', 'collector.env']) assert.equal(evaluate({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path } }).blocked, true);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'privacy-link-'));
  try {
    fs.writeFileSync(path.join(dir, '.env'), 'FAKE=value');
    fs.symlinkSync(path.join(dir, '.env'), path.join(dir, 'alias'));
    assert.equal(evaluate({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'cat alias', workdir: dir } }).blocked, true);
  } finally { fs.rmSync(dir, { recursive: true }); }
});
test('missing and malformed configuration never falls back to empty emails', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'privacy-config-test-'));
  const configPath = path.join(dir, 'fixture.json');
  try {
    assert.throws(() => loadConfig({ configPath }));
    for (const content of ['{bad', '{}', '{"emails":"wrong"}']) {
      fs.writeFileSync(configPath, content);
      assert.throws(() => loadConfig({ configPath }));
    }
    fs.writeFileSync(configPath, JSON.stringify(config));
    assert.deepEqual(loadConfig({ configPath }).emails, config.emails);
  } finally { fs.rmSync(dir, { recursive: true }); }
});
test('full private configuration output is blocked without returning its fields', () => {
  const output = JSON.stringify(config);
  const result = evaluate({ hook_event_name: 'PostToolUse', tool_response: { output } });
  assert.equal(result.blocked, true);
  assert.equal(result.reason.includes('emails'), false);
});
test('oversized final transcript record is scanned by its visible tail instead of failing the check', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'privacy-oversize-'));
  const file = path.join(dir, 'transcript.jsonl');
  try {
    fs.writeFileSync(file, JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(1100 * 1024) }] } }) + '\n');
    assert.equal(evaluate({ hook_event_name: 'Stop', transcript_path: file }), null);
    fs.writeFileSync(file, JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(1100 * 1024) + ' private@example.invalid' }] } }) + '\n');
    assert.equal(evaluate({ hook_event_name: 'Stop', transcript_path: file }).blocked, true);
  } finally { fs.rmSync(dir, { recursive: true }); }
});
test('Stop accepts a clean final message regardless of preceding reasoning', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'privacy-reasoning-'));
  const file = path.join(dir, 'transcript.jsonl');
  try {
    fs.writeFileSync(file, [
      { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'private@example.invalid' }] } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'ready' }] } },
    ].map(row => JSON.stringify(row)).join('\n'));
    assert.equal(evaluate({ hook_event_name: 'Stop', last_assistant_message: 'ready', transcript_path: file }), null);
  } finally { fs.rmSync(dir, { recursive: true }); }
});
