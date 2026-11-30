import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { evaluatePrivacyEvent, validateConfig } from '../src/home-privacy/index.js';

const home = '/Users/fixture-person';
const config = validateConfig({ emails: ['fixture@example.invalid'], user_segments: {}, home_mask: '~', prompt_policy: 'mask-note', note: 'OLD NOTICE', stop_note: 'OLD RETRY REQUEST' });
const evaluate = event => evaluatePrivacyEvent(event, { config, home });

test('source patch with environment access is not mistaken for a private file read', () => {
  const command = '*** Begin Patch\n*** Add File: src/example.js\n+const request = curl(' + ['process', 'env'].join('.') + ');\n*** End Patch';
  assert.equal(evaluate({ hook_event_name: 'PreToolUse', tool_name: 'apply_patch', tool_input: { command } }), null);
  const target = ['privacy', 'hook', 'config.json'].join('-');
  const denied = command.replace('src/example.js', '.agents/' + target);
  assert.equal(evaluate({ hook_event_name: 'PreToolUse', tool_name: 'apply_patch', tool_input: { command: denied } }).blocked, true);
});

test('clean final is not blocked by sensitive preceding reasoning', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'privacy-clean-final-'));
  try {
    const transcript_path = path.join(dir, 'session.jsonl');
    fs.writeFileSync(transcript_path, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'fixture@example.invalid' }] } }) + '\n');
    assert.equal(evaluate({ hook_event_name: 'Stop', last_assistant_message: 'Finished.', transcript_path }), null);
  } finally { fs.rmSync(dir, { recursive: true }); }
});
test('legacy mask-note cannot submit original private prompt', () => {
  const result = evaluate({ hook_event_name: 'UserPromptSubmit', prompt: 'fixture@example.invalid' });
  assert.equal(result.blocked, true);
  assert.equal(result.maskedPrompt, undefined);
});
test('tool rewrite preserves structured values and has no notice', () => {
  const result = evaluate({ hook_event_name: 'PostToolUse', tool_response: { stdout: home + '/file fixture@example.invalid', stderr: '', interrupted: false, count: 3 } });
  assert.deepEqual(result.replacement, { stdout: '~/file mail___@mail.com', stderr: '', interrupted: false, count: 3 });
  assert.equal(JSON.stringify(result).includes('OLD NOTICE'), false);
  assert.equal(result.blocked, undefined);
});
test('sensitive final ignores configured instruction to repeat entire reply', () => {
  const result = evaluate({ hook_event_name: 'Stop', last_assistant_message: 'fixture@example.invalid' });
  assert.equal(result.blocked, true);
  assert.equal(result.reason.includes('OLD RETRY REQUEST'), false);
});
