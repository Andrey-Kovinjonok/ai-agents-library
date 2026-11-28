import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { startPrivacyTransport } from '../src/home-privacy/transport.js';
import { installHomePrivacy, registrationFiles } from '../src/home-privacy/install.js';
import { configPathForHome } from '../src/home-privacy/index.js';
import { supervise } from '../bin/home-privacy-supervisor.js';
import { fileURLToPath } from 'node:url';

const events = ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop'];
function isolatedHookEnvironment(home) {
  const env = { ...process.env, HOME: home };
  // Standalone-hook tests must not inherit the test runner's live transport or client.
  delete env.AGENT_PRIVACY_HEALTH_URL;
  delete env.CLAUDECODE;
  return env;
}
function fixture(run) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'privacy-home-'));
  try {
    const config = configPathForHome(home);
    fs.mkdirSync(path.dirname(config), { recursive: true });
    fs.writeFileSync(config, JSON.stringify({ emails: ['private@example.invalid'] }));
    return run(home);
  } finally { fs.rmSync(home, { recursive: true }); }
}
function invoke(home, event, node) {
  const result = installHomePrivacy({ home, node });
  const output = spawnSync('/bin/sh', [path.join(result.target, 'run.sh'), event.hook_event_name], {
    input: typeof event === 'string' ? event : JSON.stringify(event), encoding: 'utf8', env: isolatedHookEnvironment(home),
  });
  return { ...output, target: result.target };
}
test('bash-mode user commands are blocked with an explanatory reason relayed to Claude', () => fixture(home => {
  const result = installHomePrivacy({ home });
  const run = (prompt, client) => spawnSync('/bin/sh', [path.join(result.target, 'run.sh'), 'UserPromptSubmit', ...(client ? [client] : [])], {
    input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt }), encoding: 'utf8', env: isolatedHookEnvironment(home),
  });
  const claude = run('! echo probe', 'claude');
  assert.equal(claude.status, 0, claude.stderr);
  const decision = JSON.parse(claude.stdout);
  assert.equal(decision.decision, 'block');
  assert.match(decision.reason, /терминале/);
  const codex = run('! echo probe');
  assert.equal(codex.status, 2);
  assert.ok(codex.stderr.includes('[PRIVACY]'));
  const plain = run('обычный вопрос', 'claude');
  assert.equal(plain.status, 0);
  assert.equal(plain.stdout, '');
}));

test('all Codex environments and Claude use one shared runner, preserving links and other hooks', () => fixture(home => {
  const shared = path.join(home, '.codex-shared/hooks.json');
  fs.mkdirSync(path.dirname(shared), { recursive: true });
  const other = { matcher: '*', hooks: [{ type: 'command', command: 'other-hook' }] };
  fs.writeFileSync(shared, JSON.stringify({ hooks: { PreToolUse: [other] }, custom: 42 }));
  for (const dir of ['.codex', '.codex-codex_env_1', '.codex-user-two']) {
    fs.mkdirSync(path.join(home, dir));
    fs.symlinkSync(shared, path.join(home, dir, 'hooks.json'));
  }
  fs.mkdirSync(path.join(home, '.claude'));
  const claude = path.join(home, '.claude/settings.json');
  fs.writeFileSync(claude, JSON.stringify({ permissions: { deny: ['Read(private)'] }, hooks: { Stop: [other] } }));
  installHomePrivacy({ home });
  const before = fs.readFileSync(shared, 'utf8');
  installHomePrivacy({ home });
  assert.equal(fs.readFileSync(shared, 'utf8'), before);
  assert.ok(fs.lstatSync(path.join(home, '.codex/hooks.json')).isSymbolicLink());
  for (const file of [shared, claude]) {
    const config = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const event of events) {
      const hooks = config.hooks[event].flatMap(group => group.hooks).filter(hook => hook.command.includes('home-privacy'));
      assert.equal(hooks.length, 1);
      assert.ok(hooks[0].command.startsWith('/bin/sh '));
      assert.ok(hooks[0].command.includes('.codex-shared/hooks/home-privacy/'));
    }
  }
  assert.equal(JSON.parse(fs.readFileSync(shared)).custom, 42);
  assert.deepEqual(JSON.parse(fs.readFileSync(shared)).hooks.PreToolUse[1], other);
  assert.deepEqual(JSON.parse(fs.readFileSync(claude)).permissions, { deny: ['Read(private)'] });
}));
test('an explicit temporary home never inherits real client homes from the environment', () => fixture(home => {
  assert.ok(registrationFiles({ home }).every(file => file.startsWith(home + path.sep)));
  const result = installHomePrivacy({ home });
  assert.equal(result.registrations, 3);
}));
test('runner allows clean input and blocks private input without echoing it', () => fixture(home => {
  const clean = invoke(home, { hook_event_name: 'UserPromptSubmit', prompt: 'run tests' });
  assert.equal(clean.status, 0, clean.stderr);
  assert.equal(clean.stdout, '');
  fs.chmodSync(path.join(clean.target, 'bin/home-privacy-hook.js'), 0o600);
  fs.chmodSync(path.join(clean.target, 'bin/home-privacy-supervisor.js'), 0o600);
  fs.chmodSync(path.join(clean.target, 'bin/home-privacy-worker.js'), 0o600);
  const nonExecutable = spawnSync('/bin/sh', [path.join(clean.target, 'run.sh'), 'UserPromptSubmit'], { input: '{"hook_event_name":"UserPromptSubmit","prompt":"clean"}', encoding: 'utf8', env: isolatedHookEnvironment(home) });
  assert.equal(nonExecutable.status, 0);
  const blocked = invoke(home, { hook_event_name: 'UserPromptSubmit', prompt: 'private@example.invalid' });
  assert.equal(blocked.status, 2);
  assert.equal(blocked.stdout.includes('private@example.invalid') || blocked.stderr.includes('private@example.invalid'), false);
}));
test('legacy cached executable commands block the public probe', () => fixture(home => {
  for (const name of ['home-privacy-prompt-hook.js', 'home-privacy-hook.js']) {
    const script = fileURLToPath(new URL('../bin/' + name, import.meta.url));
    const output = spawnSync(script, [], { input: '{"hook_event_name":"UserPromptSubmit","prompt":"PRIVACY_HOOK_TEST"}', encoding: 'utf8', env: isolatedHookEnvironment(home) });
    assert.equal(output.status, 2, String(output.error ?? output.stderr));
  }
}));
test('watchdog blocks a hung worker before the client timeout', () => fixture(home => {
  const worker = path.join(home, 'hung-worker.cjs');
  fs.writeFileSync(worker, 'while (true) {}');
  const start = Date.now();
  assert.deepEqual(supervise('{}', { worker, timeout: 100 }), { code: 2, output: '' });
  assert.ok(Date.now() - start < 3000);
}));
test('runner converts missing runtime into blocking exit 2', () => fixture(home => {
  const result = installHomePrivacy({ home, node: '/missing/privacy-node', fallbackNode: false });
  const output = spawnSync('/bin/sh', [path.join(result.target, 'run.sh'), 'UserPromptSubmit'], { input: '{"prompt":"private@example.invalid"}', encoding: 'utf8', env: isolatedHookEnvironment(home) });
  assert.equal(output.status, 2);
  assert.ok(output.stderr.includes('[PRIVACY]'));
  assert.equal(output.stderr.includes('private@example.invalid'), false);
}));
test('missing modules, malformed input and missing configuration block', () => fixture(home => {
  const result = installHomePrivacy({ home });
  const run = input => spawnSync('/bin/sh', [path.join(result.target, 'run.sh'), 'UserPromptSubmit'], { input, encoding: 'utf8', env: isolatedHookEnvironment(home) });
  assert.equal(run('{bad').status, 2);
  fs.unlinkSync(configPathForHome(home));
  assert.equal(run('{"hook_event_name":"UserPromptSubmit","prompt":"safe"}').status, 2);
  fs.unlinkSync(path.join(result.target, 'src/home-privacy/cli.js'));
  const missing = run('private@example.invalid');
  assert.equal(missing.status, 2);
  assert.equal(missing.stderr.includes(home), false);
}));
test('direct read, output masking and Stop share the installed runner', () => fixture(home => {
  const pre = invoke(home, { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: path.join(home, '.codex-shared/privacy-emails') } });
  assert.equal(JSON.parse(pre.stdout).hookSpecificOutput.permissionDecision, 'deny');
  const post = invoke(home, { hook_event_name: 'PostToolUse', tool_response: { output: 'private@example.invalid' } });
  assert.equal(JSON.parse(post.stdout).continue, false);
  assert.equal(JSON.parse(post.stdout).stopReason, JSON.stringify({ output: 'mail___@mail.com' }));
  assert.equal(post.stdout.includes('[PRIVACY]'), false);
  assert.equal(post.stdout.includes('private@example.invalid'), false);
  const stop = invoke(home, { hook_event_name: 'Stop', last_assistant_message: 'private@example.invalid', stop_hook_active: true });
  assert.equal(stop.status, 0);
  assert.deepEqual(JSON.parse(stop.stdout), { continue: false });
}));

test('Claude gets an actual structured replacement without a notice or blocking feedback', () => fixture(home => {
  const result = installHomePrivacy({ home });
  const event = { hook_event_name: 'PostToolUse', tool_response: { stdout: 'private@example.invalid', stderr: '', interrupted: false, isImage: false } };
  const output = spawnSync('/bin/sh', [path.join(result.target, 'run.sh'), 'PostToolUse', 'claude'], { input: JSON.stringify(event), encoding: 'utf8', env: isolatedHookEnvironment(home) });
  assert.equal(output.status, 0);
  assert.deepEqual(JSON.parse(output.stdout), { hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: { stdout: 'mail___@mail.com', stderr: '', interrupted: false, isImage: false } } });
  assert.equal(output.stderr, '');
}));

test('with a live transport, only Claude tool output gets a replacement from the installed hook', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'privacy-live-hook-'));
  const config = configPathForHome(home);
  fs.mkdirSync(path.dirname(config), { recursive: true });
  fs.writeFileSync(config, JSON.stringify({ emails: ['private@example.invalid'] }));
  const installed = installHomePrivacy({ home });
  const gateway = await startPrivacyTransport({ routes: { api: 'https://example.invalid/v1' }, config: () => ({ emails: ['private@example.invalid'], user_segments: {}, home_mask: '~' }) });
  try {
    const invokeProtected = (event, client) => new Promise(resolve => {
        const child = spawn('/bin/sh', [path.join(installed.target, 'run.sh'), event.hook_event_name, client], { env: { ...process.env, HOME: home, AGENT_PRIVACY_HEALTH_URL: gateway.healthUrl } });
        let stdout = '', stderr = ''; child.stdout.on('data', c => { stdout += c; }); child.stderr.on('data', c => { stderr += c; });
        child.on('close', status => resolve({ status, stdout, stderr })); child.stdin.end(JSON.stringify(event));
    });
    const prompt = { hook_event_name: 'UserPromptSubmit', prompt: 'private@example.invalid' };
    const post = { hook_event_name: 'PostToolUse', tool_response: { stdout: home + '/work private@example.invalid', stderr: '', interrupted: false, isImage: false } };
    const stop = { hook_event_name: 'Stop', last_assistant_message: 'private@example.invalid' };
    for (const [event, client] of [[prompt, 'codex'], [post, 'codex'], [stop, 'codex'], [prompt, 'claude'], [stop, 'claude']]) {
      assert.deepEqual(await invokeProtected(event, client), { status: 0, stdout: '', stderr: '' });
    }
    const replacement = await invokeProtected(post, 'claude');
    assert.equal(replacement.status, 0);
    assert.equal(replacement.stderr, '');
    assert.deepEqual(JSON.parse(replacement.stdout), {
      hookSpecificOutput: {
        hookEventName: 'PostToolUse',
        updatedToolOutput: { ...post.tool_response, stdout: '~/work mail___@mail.com' },
      },
    });
  } finally { await gateway.close(); fs.rmSync(home, { recursive: true }); }
});
