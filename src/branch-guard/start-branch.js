import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { branchMatches, loadProjectPolicy } from './config.js';
import { creationPlan } from './branch-creation.js';
import { gitValue } from './git.js';
import { writeBranchState } from './branch-state.js';

export function startBranch(cwd, name, options = {}) {
  let plan = creationPlan(cwd, name, options);
  if (plan.forbiddenBranches.some(pattern => branchMatches(pattern, name))) throw new Error('Имя рабочей ветки входит в список запрета коммитов');
  const run = args => execFileSync('git', args, { cwd, env: options.gitEnvironment ?? process.env,
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 }).trim();
  run(['check-ref-format', '--branch', name]);
  if (gitValue(cwd, ['show-ref', '--verify', '--hash', 'refs/heads/' + name]) !== null) throw new Error('Ветка уже существует; её история не изменена');
  fs.mkdirSync(loadProjectPolicy(cwd, options).projectDirectory, { recursive: true, mode: 0o700 });
  run(['fetch', '--no-tags', 'origin', `+refs/heads/${plan.rootBranch}:refs/remotes/origin/${plan.rootBranch}`]);
  if (plan.remoteParent && plan.parentBranch !== plan.rootBranch) {
    run(['fetch', '--no-tags', 'origin', `+refs/heads/${plan.parentBranch}:refs/remotes/origin/${plan.parentBranch}`]);
  }
  plan = creationPlan(cwd, name, options);
  const forkCommit = run(['rev-parse', '--verify', plan.startPoint + '^{commit}']);
  const resolved = loadProjectPolicy(cwd, options);
  run(['switch', '--no-track', '-c', name, plan.startPoint]);
  const branches = { ...resolved.state.branches,
    [name]: { parentBranch: plan.parentBranch, rootBranch: plan.rootBranch, forkCommit } };
  try { writeBranchState(resolved.projectDirectory, { version: 1, branches }); }
  catch (error) { throw new Error(`Ветка ${name} создана, но запись родителя не удалась: ${error.message}. Ветка не удалена.`); }
  return { branch: name, parentBranch: plan.parentBranch, rootBranch: plan.rootBranch, forkCommit };
}
