import { activeRebase, currentBranch, gitValue, resolveCommit, upstream } from "./git.js";
import { branchMatches, targetsForBranch } from "./config.js";
import { rootForParent } from './branch-creation.js';

const REBASE_FLAGS = new Set(["-i", "--interactive", "--autostash", "--no-autostash", "--keep-empty", "--no-keep-empty",
  "--reapply-cherry-picks", "--no-reapply-cherry-picks", "--rebase-merges", "--no-rebase-merges", "-r", "--fork-point", "--no-fork-point",
  "--update-refs", "--no-update-refs", "--no-verify", "--verify", "--force-rebase", "-f", "--committer-date-is-author-date",
  "--reset-author-date", "--ignore-date", "--ignore-whitespace", "--autosquash", "--no-autosquash", "--quiet", "-q", "--verbose", "-v", "--stat", "--no-stat"]);
const REBASE_VALUES = new Set(["--onto", "-s", "--strategy", "-X", "--strategy-option", "--empty", "--whitespace"]);

function rebaseIntent(command) {
  const args = command.args;
  if (args.length === 1 && ["--abort", "--quit", "--show-current-patch", "--edit-todo"].includes(args[0])) return null;
  if (args.length === 1 && ["--continue", "--skip"].includes(args[0])) return activeRebase(command.cwd);
  const positionals = [];
  let onto = null, positionalMode = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") { positionalMode = true; continue; }
    if (!positionalMode && arg.startsWith("-")) {
      const equal = arg.indexOf("=");
      const option = equal < 0 ? arg : arg.slice(0, equal);
      if (REBASE_VALUES.has(option)) {
        const value = equal < 0 ? args[++i] : arg.slice(equal+1);
        if (!value) throw new Error(`Не задано значение ${option}`);
        if (option === "--onto") { if (onto) throw new Error("Основа --onto задана несколько раз"); onto = value; }
      } else if (!REBASE_FLAGS.has(option)) throw new Error(`Параметр ${option} не входит в проверяемую форму перебазирования`);
    } else positionals.push(arg);
  }
  if (positionals.length > 2) throw new Error("Неоднозначные аргументы перебазирования");
  const branch = positionals[1]?.replace(/^refs\/heads\//u, "") ?? currentBranch(command.cwd);
  if (!branch) throw new Error("Текущая версия не привязана к локальной ветке");
  if (gitValue(command.cwd, ["show-ref", "--verify", "--hash", `refs/heads/${branch}`]) === null) throw new Error("Целевая ветка не является существующей локальной веткой");
  const target = onto ?? positionals[0] ?? upstream(command.cwd, branch);
  if (!target) throw new Error("Не найдена отслеживаемая основа; укажи её явно");
  return { branch, target };
}

export function pullUsesRebase(command) {
  let explicit;
  for (const arg of command.args) {
    if (arg === "--no-rebase" || arg === "--rebase=false") explicit = false;
    else if (arg === "-r" || arg === "--rebase" || arg.startsWith("--rebase=")) explicit = true;
  }
  if (explicit !== undefined) return explicit;
  const branch = currentBranch(command.cwd);
  const overridden = key => command.overrides?.findLast(entry => entry.startsWith(key+"="))?.slice(key.length+1);
  const value = (branch && (overridden(`branch.${branch}.rebase`) ?? gitValue(command.cwd, ["config", "--get", `branch.${branch}.rebase`])))
    ?? overridden("pull.rebase") ?? gitValue(command.cwd, ["config", "--get", "pull.rebase"]);
  return value !== null && value !== undefined && !["false", "0", "no"].includes(value);
}

function pullIntent(command) {
  const branch = currentBranch(command.cwd);
  if (!branch) throw new Error("Не определена локальная ветка для pull --rebase");
  const args = command.args;
  const positionals = [];
  for (const arg of args) {
    if (["-r", "--rebase", "--autostash", "--no-autostash", "--ff-only", "--no-tags", "--tags", "--prune", "--quiet", "-q", "--verbose", "-v"].includes(arg) || arg.startsWith("--rebase=")) continue;
    if (arg.startsWith("-")) throw new Error(`Непроверяемый параметр pull: ${arg}`);
    positionals.push(arg);
  }
  if (positionals.length > 2) throw new Error("Несколько источников pull требуют отдельной проверки");
  if (!positionals.length) return { branch, target:upstream(command.cwd, branch) };
  const remote = positionals[0];
  const remotes = gitValue(command.cwd, ["remote"])?.split("\n") ?? [];
  if (!remotes.includes(remote)) throw new Error("pull требует именованного настроенного источника");
  let remoteBranch = positionals[1];
  if (!remoteBranch) {
    if (gitValue(command.cwd, ["config", "--get", `branch.${branch}.remote`]) !== remote) throw new Error("Не задана ветка источника pull");
    remoteBranch = gitValue(command.cwd, ["config", "--get", `branch.${branch}.merge`]);
  }
  remoteBranch = remoteBranch?.replace(/^refs\/heads\//u, "");
  if (!remoteBranch || /[:*^~]/u.test(remoteBranch)) throw new Error("Неоднозначное имя ветки источника pull");
  return { branch, target:`refs/remotes/${remote}/${remoteBranch}` };
}

export function checkRebase(command, policy) {
  if (command.subcommand === "rebase" && command.args.length === 1 && ["--abort", "--quit", "--show-current-patch", "--edit-todo"].includes(command.args[0])) return null;
  if (command.error) throw new Error(command.error);
  if (command.previousMutation) throw new Error("До перебазирования в этой же команде меняется состояние Git; раздели операции для повторной проверки");
  if (command.dynamic) throw new Error("Основа или параметры заданы подстановкой; укажи явную команду");
  if (command.overrides?.some(entry => !entry.startsWith("pull.rebase=") && !entry.match(/^branch\..+\.rebase=/u))) {
    throw new Error("Настройки Git изменены внутри команды; выполни перебазирование с явной неизменённой конфигурацией");
  }
  const intent = command.subcommand === "pull" ? pullIntent(command) : rebaseIntent(command);
  if (!intent) return null;
  const { branch, target } = intent;
  const actual = resolveCommit(command.cwd, target);
  const continuing = command.subcommand === "rebase"
    && command.args.length === 1 && ["--continue", "--skip"].includes(command.args[0]);
  if (!continuing && !actual.ref?.startsWith("refs/heads/")) {
    throw new Error("Перебазирование разрешено только на локальную ветку. Обнови локальную основу и укажи её имя");
  }
  if (!policy) return { branch, target };
  if (policy.protectedBranches.some(pattern => branchMatches(pattern, branch))) throw new Error(`Ветка ${branch} защищена от перебазирования`);
  let allowed = targetsForBranch(policy, branch);
  const parent = policy.branchParents?.[branch];
  const root = policy.stackRoots?.[branch] ?? policy.baseBranch;
  if (parent && root && allowed.length === 1 && allowed[0] === parent) {
    if (parent === root) allowed = [`origin/${root}`];
    else {
      rootForParent(command.cwd, parent, [root], policy, branch);
      const parentRef = gitValue(command.cwd, ['show-ref', '--verify', '--hash', `refs/heads/${parent}`]) !== null ? parent : `origin/${parent}`;
      allowed = [parentRef];
      if (gitValue(command.cwd, ['merge-base', '--is-ancestor', parentRef, `refs/remotes/origin/${root}`]) !== null) allowed.push(`origin/${root}`);
    }
  }
  if (!allowed.length) throw new Error(`Для ветки ${branch} перебазирование отключено`);
  const expected = allowed.map(ref => resolveCommit(command.cwd, ref));
  const permitted = expected.some(ref => {
    const localRef = ref.ref?.startsWith("refs/remotes/")
      ? ref.ref.replace(/^refs\/remotes\/[^/]+\//u, "refs/heads/") : ref.ref;
    if (!localRef?.startsWith("refs/heads/") || ref.oid !== actual.oid) return false;
    if (!continuing) return actual.ref === localRef;
    return gitValue(command.cwd, ["show-ref", "--verify", "--hash", localRef]) === actual.oid;
  });
  if (!permitted) throw new Error(`Основа ${target} запрещена для ${branch}. Настроенные основы (используй актуальную локальную ветку): ${allowed.join(", ")}`);
  return { branch, target };
}
