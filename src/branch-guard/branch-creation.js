import { loadProjectPolicy, targetsForBranch, validateBranchName, branchMatches } from './config.js';
import { gitValue } from './git.js';

function parentReference(cwd, parent) {
  return gitValue(cwd, ['show-ref', '--verify', '--hash', 'refs/heads/' + parent]) !== null
    ? 'refs/heads/' + parent : 'refs/remotes/origin/' + parent;
}

export function rootForParent(cwd, parent, roots, policy, child) {
  const seen = new Set([child]);
  let current = parent;
  while (true) {
    if (seen.has(current)) throw new Error('Обнаружен цикл родительских веток');
    seen.add(current);
    if (roots.includes(current)) return current;
    const recorded = policy.stackRoots?.[current];
    if (recorded && roots.includes(recorded)) {
      const record = policy.stackRecords[current];
      const ref = parentReference(cwd, current);
      if (gitValue(cwd, ['merge-base', '--is-ancestor', record.forkCommit, ref]) !== null
        || gitValue(cwd, ['merge-base', '--is-ancestor', 'refs/remotes/origin/' + recorded, ref]) !== null) return recorded;
      throw new Error('Запись родителя устарела: ветка больше не содержит точку создания или разрешённую основу');
    }
    if (Object.hasOwn(policy.branchParents ?? {}, current)) {
      current = policy.branchParents[current];
      continue;
    }
    const reference = parentReference(cwd, current);
    for (const root of roots) {
      if (gitValue(cwd, ['merge-base', '--is-ancestor', 'refs/remotes/origin/' + root, reference]) !== null) return root;
    }
    throw new Error('Не подтверждён родитель от разрешённой основы; укажи известную связь веток в branchParents');
  }
}

export function creationPlan(cwd, name, options = {}) {
  validateBranchName(name, 'Новое имя ветки');
  const resolved = loadProjectPolicy(cwd, options);
  if (!resolved.configured || !resolved.policy.enabled) throw new Error('Агент должен сначала настроить baseBranch проекта в git-branch-guard; выбирать beta/main наугад нельзя');
  const { policy, forbiddenBranches, baseBranch } = resolved;
  if (!baseBranch) throw new Error('Задай одну baseBranch (старый неоднозначный список требует явной branchCreation.base)');
  const rules = policy.branchCreation ?? {};
  if (rules.base && rules.base.replace(/^refs\/remotes\//u, '') !== 'origin/' + baseBranch) throw new Error('Старое branchCreation.base противоречит allowedTargets/baseBranch');
  if (rules.namePattern && !new RegExp('^(?:' + rules.namePattern + ')$').test(name)) throw new Error('Недопустимое имя ветки: агент должен использовать ' + (rules.nameTemplate ?? rules.namePattern) + '; номер задачи нельзя выдумывать');
  const parent = validateBranchName(options.parentBranch ?? policy.branchParents?.[name] ?? baseBranch, 'Родительская ветка');
  let allowed = targetsForBranch(policy, name);
  if (!allowed.length && resolved.baseBranch) allowed = [`origin/${baseBranch}`];
  const roots = allowed.flatMap(ref => { const m = /^(?:refs\/remotes\/)?origin\/(.+)$/.exec(ref); return m ? [m[1]] : []; });
  if (allowed.includes(parent) || allowed.includes('refs/heads/' + parent)) roots.push(policy.stackRoots?.[name] ?? baseBranch);
  if (!roots.length) throw new Error('Родитель не разрешён правилами основы проекта');
  if (parent === baseBranch && !roots.includes(baseBranch)) throw new Error('Для этой ветки задана особая основа; явно укажи --from <ветка> по правилу проекта');
  if (forbiddenBranches.some(pattern => branchMatches(pattern, parent)) && !roots.includes(parent)
    && !allowed.includes(parent) && !allowed.includes('refs/heads/' + parent)) throw new Error('Для защищённой родительской основы требуется явное исключение проекта');
  // A legacy rule naming the parent is an explicit project permission. It must
  // remain usable after the base advances, even before parent records existed.
  const legacyParent = (allowed.includes(parent) || allowed.includes('refs/heads/' + parent))
    && !policy.stackRecords?.[parent] && !Object.hasOwn(policy.branchParents ?? {}, name);
  const rootBranch = legacyParent && roots.includes(baseBranch) ? baseBranch : rootForParent(cwd, parent, roots, policy, name);
  const startPoint = parent === rootBranch ? 'refs/remotes/origin/' + parent : parentReference(cwd, parent);
  return { base: parent, parentBranch: parent, rootBranch, startPoint,
    remoteParent: startPoint.startsWith('refs/remotes/origin/'),
    nameTemplate: rules.nameTemplate ?? null, namePattern: rules.namePattern ?? null, forbiddenBranches };
}
