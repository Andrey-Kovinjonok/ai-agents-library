import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const hook = fileURLToPath(new URL('../bin/secret-guard-hook.js', import.meta.url));
const run = (event, harness) => spawnSync(process.execPath, [hook, ...(harness ? ['--harness', harness] : [])], {
  input: JSON.stringify(event), encoding: 'utf8',
});

test('PostToolUse masks literal secrets in tool output keeping structure (claude)', () => {
  const out = run({
    hook_event_name: 'PostToolUse',
    tool_response: { stdout: 'node vless://uuid1234567890ab@vpn.invalid:443 transport=tcp', stderr: '', count: 2 },
  }, 'claude');
  assert.equal(out.status, 0, out.stderr);
  const parsed = JSON.parse(out.stdout);
  assert.equal(parsed.hookSpecificOutput.hookEventName, 'PostToolUse');
  assert.match(parsed.hookSpecificOutput.updatedToolOutput.stdout, /vless:\/\/\*+@vpn\.invalid:443 transport=tcp/);
  assert.equal(parsed.hookSpecificOutput.updatedToolOutput.count, 2);
  assert.equal(out.stdout.includes('uuid1234567890ab'), false);
});

test('JSON password fields masked only with a VPN context, clean output passes untouched', () => {
  const withCtx = run({
    hook_event_name: 'PostToolUse',
    tool_response: { output: 'sing-box users: {"password":"plainsecret123","tag":"main"}' },
  }, 'claude');
  const masked = JSON.parse(withCtx.stdout).hookSpecificOutput.updatedToolOutput.output;
  assert.match(masked, /"password":"\*+"/);
  assert.match(masked, /"tag":"main"/);
  assert.equal(withCtx.stdout.includes('plainsecret123'), false);
  const noCtx = run({
    hook_event_name: 'PostToolUse',
    tool_response: { output: '{"password":"plainsecret123"}' },
  }, 'claude');
  assert.equal(noCtx.status, 0);
  assert.equal(noCtx.stdout, '');
});

test('store reads stay denied for claude', () => {
  const out = run({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: '/etc/fwknoprc' } }, 'claude');
  assert.equal(JSON.parse(out.stdout).hookSpecificOutput.permissionDecision, 'deny');
});

test('output-risk commands pass through — PostToolUse masks the output instead', () => {
  const event = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'uci show zeroblock | grep -o proxy_string' } };
  for (const harness of ['claude', undefined]) {
    const out = run(event, harness);
    assert.equal(out.status, 0, out.stderr);
    assert.equal(out.stdout, '');
  }
});

test('literal secret in command is masked via updatedInput and executed', () => {
  const cmd = 'echo fixture vless://userFAKE9@vpn.invalid:443';
  const out = run({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: cmd } }, 'claude');
  const parsed = JSON.parse(out.stdout);
  assert.equal(parsed.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.match(parsed.hookSpecificOutput.updatedInput.command, /vless:\/\/\*+@vpn\.invalid:443/);
  assert.equal(out.stdout.includes('userFAKE9'), false);
});

test('clean commands pass silently', () => {
  const out = run({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'npm test' } }, 'claude');
  assert.equal(out.status, 0);
  assert.equal(out.stdout, '');
});
