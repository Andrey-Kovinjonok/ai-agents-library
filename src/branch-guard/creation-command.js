import { gitValue } from './git.js';

export function checkCreationCommand(invocation) {
  const { subcommand: name, args, cwd } = invocation;
  if (!['branch', 'switch', 'checkout', 'worktree'].includes(name)) return;
  let branch = null, start = null, forced = args.some(arg => ['-f', '--force'].includes(arg));
  const positional = [];
  if (name === 'branch') {
    if (args.some(arg => ['-c', '-C', '--copy'].includes(arg))) throw new Error('Для создания рабочей ветки используй git start-branch; копирование и замена ветки этой командой не разрешены');
    if (args.some(arg => /^-(?:d|D|m|M|c|C)$|^--(?:list|delete|move|copy|show-current|edit-description|set-upstream-to|unset-upstream|format|sort|contains|no-contains|points-at)(?:=|$)/.test(arg))) return;
    if (args.some(arg => ['-a', '-r', '-l', '-v', '-vv', '--all', '--remotes', '-u'].includes(arg))) return;
    const values = args.filter(arg => !arg.startsWith('-'));
    if (!values.length) return;
    [branch, start] = values;
  } else {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (['-b', '-B', '-c', '-C', '--create', '--force-create', '--orphan'].includes(arg)) {
        branch = args[++i]; forced ||= ['-B', '-C', '--force-create'].includes(arg);
      } else if (/^-[bBcC].+/.test(arg)) {
        branch = arg.slice(2); forced ||= /^-[BC]/.test(arg);
      } else if (/^--(?:create|force-create|orphan)=/.test(arg)) {
        branch = arg.slice(arg.indexOf('=') + 1); forced ||= arg.startsWith('--force-create=');
      } else if (!arg.startsWith('-')) positional.push(arg);
    }
    if (!branch) return;
    start = name === 'worktree' ? positional[2] : positional[0];
  }
  if (invocation.dynamic || invocation.previousMutation || forced) throw new Error('Создание или замена ветки требует отдельной проверяемой команды git start-branch <имя> [--from <родитель>]');
  const remote = start?.replace(/^refs\/remotes\//u, '');
  const slash = remote?.indexOf('/') ?? -1;
  if (slash > 0 && remote.slice(slash + 1) === branch
    && gitValue(cwd, ['show-ref', '--verify', '--hash', 'refs/remotes/' + remote]) !== null) return;
  throw new Error('Агент должен сам создать новую рабочую ветку через git start-branch <имя> [--from <родитель>] по настройкам проекта. Существующую удалённую ветку подключают без пересоздания.');
}
