import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';
import { maskTerminalHome } from '../src/home-privacy/terminal.js';

const home = '/Users/fixture-private';

test('terminal output replaces home in text, tool calls and shell output across writes', async () => {
  const source = Readable.from([
    'Ответ ', home + '/first\r\n\x1b[34mRead(/Users/fi',
    'xture-private/second)\x1b[0m\r\n', '== ' + home + '/third\r\n',
    '/Users/fixture-other /Users/fixture-priv',
  ]);
  const chunks = await source.pipe(maskTerminalHome(home)).toArray();
  assert.equal(Buffer.concat(chunks).toString(),
    'Ответ ~/first\r\n\x1b[34mRead(~/second)\x1b[0m\r\n== ~/third\r\n' +
    '/Users/fixture-other /Users/fixture-priv');
});

test('terminal masks the owner after replacing the full home path', async () => {
  const { maskTerminalOutput } = await import('../src/home-privacy/terminal.js');
  const source = Readable.from([
    '-rw------- 1 fixture-pri', 'vate staff ' + home + '/settings.txt\r\n',
    'otherfixture-private fixture-private-extra fixture-private',
  ]);
  const chunks = await source.pipe(maskTerminalOutput(home, 'fixture-private')).toArray();
  assert.equal(Buffer.concat(chunks).toString(),
    '-rw------- 1 [USER] staff ~/settings.txt\r\notherfixture-private fixture-private-extra [USER]');
});

test('terminal uses the configured replacement for the current owner', async () => {
  const { maskTerminalOutput } = await import('../src/home-privacy/terminal.js');
  const chunks = await Readable.from(['owner ', 'fixture-private', ' ' + home])
    .pipe(maskTerminalOutput(home, 'fixture-private', { user_segments: { 'fixture-private': '[OWNER]' } })).toArray();
  assert.equal(Buffer.concat(chunks).toString(), 'owner [OWNER] ~');
});

test('terminal masks the configured account email across writes before masking the owner', async () => {
  const { maskTerminalOutput } = await import('../src/home-privacy/terminal.js');
  const config = {
    emails: ['fixture-private@example.invalid', 'second@example.invalid', 'third@example.invalid'],
    email_mask: 'hidden@example.invalid',
  };
  const chunks = await Readable.from([
    '\x1b[34mAccount:\x1b[0m Fixture-Private@exam',
    'ple.invalid\r\nsecond@example.invalid THIRD@example.invalid\r\nOther: other@example.invalid\r\n',
  ]).pipe(maskTerminalOutput(home, 'fixture-private', config)).toArray();
  assert.equal(Buffer.concat(chunks).toString(),
    '\x1b[34mAccount:\x1b[0m hidden@example.invalid\r\nhidden@example.invalid hidden@example.invalid\r\nOther: other@example.invalid\r\n');
});

test('launcher filters interactive sessions and leaves utility subcommands unwrapped', async () => {
  const { usesInteractiveTerminal } = await import('../src/home-privacy/launch.js');
  assert.equal(usesInteractiveTerminal('codex', ['-c', 'cli_auth_credentials_store="file"', '--profile', 'exec']), true);
  assert.equal(usesInteractiveTerminal('codex', ['-C', '/fixture/work', 'resume', '--last']), true);
  assert.equal(usesInteractiveTerminal('codex', ['fork']), true);
  assert.equal(usesInteractiveTerminal('codex', ['-c', 'model="fixture"', 'exec', '--json']), false);
  assert.equal(usesInteractiveTerminal('codex', ['e', '--json']), false);
  assert.equal(usesInteractiveTerminal('codex', ['app-server']), false);
  assert.equal(usesInteractiveTerminal('codex', ['--version']), false);
  assert.equal(usesInteractiveTerminal('claude', ['--print', 'fixture']), false);
});
