import assert from 'node:assert/strict';
import test from 'node:test';
import { updateProductProject } from '../src/project-locations.js';
import { creationPlan } from '../src/branch-guard/branch-creation.js';
import { evaluateBranchGuard } from '../src/branch-guard/hook.js';
import { fixture, git, payload, fixtureEnvironment } from './branch-guard-fixtures.js';
import { startBranch } from '../src/branch-guard/start-branch.js';
import { loadProjectPolicy, branchMatches } from '../src/branch-guard/config.js';
import fs from 'node:fs';
import path from 'node:path';
import { evaluateCommandHookEvent } from '../src/approval-continuation/command-hook-adapter.js';

test('one baseBranch supplies the base and automatically forbids commits', async t => {
  const f = await fixture(t);
  await updateProductProject('git-branch-guard', f.repository, { baseBranch: 'beta', forbiddenBranches: ['main', 'dev'] }, f.options);
  f.savePolicy({ schemaVersion: 1, enabled: true, branchRules: [] });
  assert.equal(creationPlan(f.repository, 'fix/example', f.options).base, 'beta');
  git(f.repository, ['symbolic-ref', 'HEAD', 'refs/heads/beta']);
  const result = evaluateBranchGuard(payload('git commit -m example', f.repository), f.options);
  assert.equal(result.status, 'deny');
  assert.match(result.reason, /Агент должен сам/);
});

test('an array baseBranch is rejected rather than guessed', async t => {
  const f = await fixture(t);
  await updateProductProject('git-branch-guard', f.repository, { baseBranch: ['main', 'beta'] }, f.options);
  assert.throws(() => creationPlan(f.repository, 'fix/example', f.options), /baseBranch/);
});

test('legacy policy still selects beta and rejects main as rebase base', async t => {
  const f = await fixture(t);
  assert.equal(creationPlan(f.repository, 'fix/example', f.options).base, 'beta');
  assert.equal(evaluateBranchGuard(payload('git rebase origin/main', f.repository), f.options).status, 'deny');
  assert.equal(evaluateBranchGuard(payload('git rebase beta', f.repository), f.options).status, 'pass');
});

test('manually created hotfix from main allows commits while main stays forbidden', async t => {
  const f = await fixture(t);
  await updateProductProject('git-branch-guard', f.repository, { baseBranch: 'beta', forbiddenBranches: ['main'] }, f.options);
  git(f.repository, ['update-ref', 'refs/heads/hotfix/manual', f.main]);
  git(f.repository, ['symbolic-ref', 'HEAD', 'refs/heads/hotfix/manual']);
  assert.equal(evaluateBranchGuard(payload('git commit -m hotfix', f.repository), f.options).status, 'pass');
  assert.equal(git(f.repository, ['rev-parse', 'HEAD']), f.main);
  git(f.repository, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  assert.equal(evaluateBranchGuard(payload('git commit -m main', f.repository), f.options).status, 'deny');
});

test('creation defaults to beta, never to the currently open feature branch', async t => {
  const f = await fixture(t);
  const plan = creationPlan(f.repository, 'fix/default', f.options);
  assert.equal(plan.parentBranch, 'beta');
  assert.equal(plan.startPoint, 'refs/remotes/origin/beta');
});

test('explicit and configured stack parents are honored; unrelated parent is denied', async t => {
  const f = await fixture(t);
  const explicit = creationPlan(f.repository, 'feat/child', { ...f.options, parentBranch: 'feature/test' });
  assert.equal(explicit.parentBranch, 'feature/test');
  assert.equal(explicit.startPoint, 'refs/heads/feature/test');
  f.savePolicy({ ...f.policy, branchParents: { 'feat/child': 'feature/test' } });
  assert.equal(creationPlan(f.repository, 'feat/child', f.options).parentBranch, 'feature/test');
  assert.throws(() => creationPlan(f.repository, 'feat/child', { ...f.options, parentBranch: 'main' }), /родител|основ/);
});

test('cycles in declared parents are denied', async t => {
  const f = await fixture(t);
  f.savePolicy({ ...f.policy, branchParents: { 'feat/a': 'feat/b', 'feat/b': 'feat/a' } });
  assert.throws(() => creationPlan(f.repository, 'feat/a', f.options), /цикл/i);
});

test('explicit hotfix root is permitted by an exception without changing project base', async t => {
  const f = await fixture(t);
  f.savePolicy({ ...f.policy, branchRules: [{ branch: 'hotfix/*', allowedTargets: ['origin/main'] }] });
  const plan = creationPlan(f.repository, 'hotfix/example', { ...f.options, parentBranch: 'main' });
  assert.equal(plan.rootBranch, 'main');
  assert.equal(plan.parentBranch, 'main');
  assert.throws(() => creationPlan(f.repository, 'hotfix/example', f.options), /--from/);
  assert.equal(creationPlan(f.repository, 'feat/normal', f.options).rootBranch, 'beta');
});

test('real creation records parent and defaults to base even with another feature open', async t => {
  const f = await fixture(t);
  const options = { ...f.options, gitEnvironment: fixtureEnvironment };
  const result = startBranch(f.repository, 'feat/first', options);
  assert.equal(result.parentBranch, 'beta');
  assert.equal(git(f.repository, ['rev-parse', 'HEAD']), f.beta);
  assert.equal(loadProjectPolicy(f.repository, f.options).state.branches['feat/first'].forkCommit, f.beta);
  startBranch(f.repository, 'feat/second', options);
  assert.equal(loadProjectPolicy(f.repository, f.options).state.branches['feat/second'].parentBranch, 'beta');
  assert.throws(() => startBranch(f.repository, 'feat/first', options), /уже существует/);
});

test('recorded stack survives base advancing and rebases on parent until parent is merged', async t => {
  const f = await fixture(t);
  const options = { ...f.options, gitEnvironment: fixtureEnvironment };
  startBranch(f.repository, 'feat/parent', options);
  git(f.repository, ['update-ref', 'refs/heads/feat/parent', f.head]);
  const tree = git(f.repository, ['mktree'], '');
  const advanced = git(f.repository, ['commit-tree', tree, '-p', f.beta, '-m', 'advance base']);
  git(f.repository, ['update-ref', 'refs/heads/beta', advanced]);
  startBranch(f.repository, 'feat/child', { ...options, parentBranch: 'feat/parent' });
  assert.equal(git(f.repository, ['rev-parse', 'HEAD']), f.head);
  assert.equal(evaluateBranchGuard(payload('git rebase feat/parent', f.repository), f.options).status, 'pass');
  assert.equal(evaluateBranchGuard(payload('git rebase origin/beta', f.repository), f.options).status, 'deny');
  git(f.repository, ['update-ref', 'refs/remotes/origin/beta', f.head]);
  git(f.repository, ['update-ref', 'refs/heads/beta', f.head]);
  assert.equal(evaluateBranchGuard(payload('git rebase beta', f.repository), f.options).status, 'pass');
});

test('explicit hotfix creation records main without changing normal beta default', async t => {
  const f = await fixture(t);
  f.savePolicy({ ...f.policy, branchRules: [{ branch: 'hotfix/*', allowedTargets: ['origin/main'] }] });
  const result = startBranch(f.repository, 'hotfix/example', { ...f.options, parentBranch: 'main', gitEnvironment: fixtureEnvironment });
  assert.equal(result.rootBranch, 'main');
  assert.equal(git(f.repository, ['rev-parse', 'HEAD']), f.main);
  assert.equal(evaluateBranchGuard(payload('git commit -m fix', f.repository), f.options).status, 'pass');
  assert.equal(creationPlan(f.repository, 'feat/next', f.options).parentBranch, 'beta');
});

test('hotfix exception uses a single baseBranch string', async t => {
  const f = await fixture(t);
  f.savePolicy({ ...f.policy, branchRules: [{ branch: 'hotfix/*', baseBranch: 'main' }] });
  assert.equal(creationPlan(f.repository, 'hotfix/example', { ...f.options, parentBranch: 'main' }).rootBranch, 'main');
});

test('a deleted and recreated parent cannot reuse stale stack proof', async t => {
  const f = await fixture(t);
  startBranch(f.repository, 'feat/parent', { ...f.options, gitEnvironment: fixtureEnvironment });
  git(f.repository, ['update-ref', 'refs/heads/feat/parent', f.main]);
  assert.throws(() => creationPlan(f.repository, 'feat/child', { ...f.options, parentBranch: 'feat/parent' }), /устарела/);
});

test('new baseBranch works without an optional policy file', async t => {
  const f = await fixture(t);
  await updateProductProject('git-branch-guard', f.repository, { baseBranch: 'beta', forbiddenBranches: [] }, f.options);
  fs.unlinkSync(f.policyFile);
  assert.equal(creationPlan(f.repository, 'feat/minimal', f.options).parentBranch, 'beta');
  git(f.repository, ['symbolic-ref', 'HEAD', 'refs/heads/beta']);
  assert.equal(evaluateBranchGuard(payload('git commit -m blocked', f.repository), f.options).status, 'deny');
});

test('migrating a disabled default preserves rebase refusal and permits normal creation', async t => {
  const f = await fixture(t);
  await updateProductProject('git-branch-guard', f.repository, { baseBranch: 'beta' }, f.options);
  f.savePolicy({ ...f.policy, allowedTargets: [] });
  startBranch(f.repository, 'feat/default-off', { ...f.options, gitEnvironment: fixtureEnvironment });
  assert.equal(evaluateBranchGuard(payload('git rebase origin/beta', f.repository), f.options).status, 'deny');
  assert.equal(evaluateBranchGuard(payload('git commit -m allowed', f.repository), f.options).status, 'pass');
});

test('an explicit legacy stack exception stays valid after the base advances', async t => {
  const f = await fixture(t);
  f.savePolicy({ ...f.policy, branchRules: [{ branch: 'feat/legacy-child', allowedTargets: ['origin/beta', 'feature/test'] }] });
  const tree = git(f.repository, ['mktree'], '');
  const advanced = git(f.repository, ['commit-tree', tree, '-p', f.beta, '-m', 'advance base']);
  git(f.repository, ['update-ref', 'refs/remotes/origin/beta', advanced]);
  const plan = creationPlan(f.repository, 'feat/legacy-child', { ...f.options, parentBranch: 'feature/test' });
  assert.equal(plan.parentBranch, 'feature/test');
  assert.equal(plan.rootBranch, 'beta');
});

test('another protected root requires an exception even when it contains the default base', async t => {
  const f = await fixture(t);
  git(f.repository, ['update-ref', 'refs/heads/main', f.beta]);
  git(f.repository, ['update-ref', 'refs/remotes/origin/main', f.beta]);
  assert.throws(() => creationPlan(f.repository, 'fix/ordinary', { ...f.options, parentBranch: 'main' }), /исключение/);
});

test('a forbidden local branch cannot be rewritten by rebasing it', async t => {
  const f = await fixture(t);
  await updateProductProject('git-branch-guard', f.repository, { baseBranch: 'beta', forbiddenBranches: ['main'] }, f.options);
  f.savePolicy({ schemaVersion: 1, enabled: true });
  assert.equal(evaluateBranchGuard(payload('git rebase origin/beta main', f.repository), f.options).status, 'deny');
});

test('legacy fully qualified origin refs select the same single base', async t => {
  const f = await fixture(t);
  f.savePolicy({ ...f.policy, allowedTargets: ['refs/remotes/origin/beta'], branchCreation: { base: 'refs/remotes/origin/beta' } });
  assert.equal(creationPlan(f.repository, 'feat/legacy-ref', f.options).parentBranch, 'beta');
});

test('push protection checks the destination as well as the current branch', async t => {
  const f = await fixture(t);
  assert.equal(evaluateBranchGuard(payload('git push origin feature/test', f.repository), f.options).status, 'pass');
  assert.equal(evaluateBranchGuard(payload('git push --force-with-lease origin feature/test', f.repository), f.options).status, 'pass');
  assert.equal(evaluateBranchGuard(payload('git push origin HEAD:main', f.repository), f.options).status, 'deny');
  assert.equal(evaluateBranchGuard(payload('git push --all origin', f.repository), f.options).status, 'deny');
});

test('legacy fallback also rejects pushing an unknown project into main', async t => {
  const f = await fixture(t);
  const options = { homeDir: f.homeDir, agentsRoot: path.join(f.temp, 'empty-agents'), legacyFallback: true };
  assert.equal(evaluateBranchGuard(payload('git push origin HEAD:main', f.repository), options).status, 'deny');
  assert.equal(evaluateBranchGuard(payload('git push origin feature/test', f.repository), options).status, 'unconfigured');
});

test('legacy bracket patterns still protect matching branch names', async t => {
  const f = await fixture(t);
  assert.equal(branchMatches('release/[0-9]*', 'release/42'), true);
  assert.equal(branchMatches('release/[0-9]*', 'release/test'), false);
  await updateProductProject('git-branch-guard', f.repository, { forbiddenBranches: ['release/[0-9]*'] }, f.options);
  git(f.repository, ['update-ref', 'refs/heads/release/42', f.head]);
  git(f.repository, ['symbolic-ref', 'HEAD', 'refs/heads/release/42']);
  assert.equal(evaluateBranchGuard(payload('git commit -m blocked', f.repository), f.options).status, 'deny');
});

test('both clients use the common gate for direct creation and existing remote tracking', async t => {
  const f = await fixture(t);
  for (const command of ['git switch -c feat/new', 'git checkout -b feat/new origin/main', 'git branch feat/new', 'git worktree add -b feat/new /tmp/fixture origin/beta', 'git switch -C main origin/main', 'git branch -f main origin/main', 'git switch -f -c main origin/main', 'git branch -C feature/test main']) {
    assert.equal(evaluateBranchGuard(payload(command, f.repository), f.options).status, 'deny', command);
  }
  git(f.repository, ['update-ref', 'refs/remotes/origin/hotfix/existing', f.main]);
  assert.equal(evaluateBranchGuard(payload('git switch -c hotfix/existing origin/hotfix/existing', f.repository), f.options).status, 'pass');
});

for (const harness of ['codex', 'claude']) test(`${harness}: protected-branch refusal does not consume commit permission`, async t => {
  const f = await fixture(t);
  const stateDirectory = path.join(f.temp, 'permissions');
  fs.mkdirSync(stateDirectory);
  const options = { harness, stateDirectory, branchPolicy: f.options };
  const event = { session_id: 'branch-policy-test', turn_id: 'turn', cwd: f.repository };
  git(f.repository, ['symbolic-ref', 'HEAD', 'refs/heads/beta']);
  evaluateCommandHookEvent({ ...event, hook_event_name: 'UserPromptSubmit', prompt: 'КОММИТЬ' }, options);
  const command = { command: 'git commit -m example' };
  const denied = evaluateCommandHookEvent({ ...event, hook_event_name: 'PreToolUse', tool_use_id: 'blocked', tool_input: command }, options);
  assert.equal(denied.kind, 'block');
  assert.match(denied.message, /защищённую ветку beta/);
  git(f.repository, ['update-ref', 'refs/heads/hotfix/manual', f.main]);
  git(f.repository, ['symbolic-ref', 'HEAD', 'refs/heads/hotfix/manual']);
  assert.equal(evaluateCommandHookEvent({ ...event, hook_event_name: 'PreToolUse', tool_use_id: 'allowed', tool_input: command }, options).kind, 'none');
});

test('rebasing requires a local branch even without a project policy', async t => {
  const f = await fixture(t);
  git(f.repository, ['update-ref', 'refs/remotes/mirror/beta', f.beta]);
  const inspect = (command, options = f.options) =>
    evaluateBranchGuard(payload(command, f.repository), options);
  for (const command of [
    'git rebase origin/beta',
    'git rebase refs/remotes/origin/beta',
    'git rebase mirror/beta',
    'git rebase @{upstream}',
    'git rebase',
    'git rebase --onto origin/beta beta',
    'git pull --rebase origin beta',
  ]) {
    const result = inspect(command);
    assert.equal(result.status, 'deny', command);
    assert.match(result.reason, /локальн/, command);
  }
  const unknown = inspect('git rebase origin/beta', {
    ...f.options, agentsRoot: path.join(f.temp, 'unconfigured'),
  });
  assert.equal(unknown.status, 'deny');
  f.savePolicy({ ...f.policy, enabled: false });
  assert.equal(inspect('git rebase origin/beta').status, 'deny');
  f.savePolicy(f.policy);
  assert.equal(inspect('git rebase beta').status, 'pass');
  assert.equal(inspect('git rebase refs/heads/beta').status, 'pass');
  git(f.repository, ['update-ref', 'refs/remotes/origin/beta', f.head]);
  assert.equal(inspect('git rebase beta').status, 'deny');
});
