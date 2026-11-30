export function checkPush(command, branch) {
  if (command.dynamic || command.previousMutation || command.overrides?.length) throw new Error('Отправку нужно выполнить отдельной явной командой без изменения настроек Git');
  const flags = new Set(['-u', '--set-upstream', '--force-with-lease', '--no-verify', '--dry-run', '-n', '--porcelain', '--quiet', '-q', '--verbose', '-v', '--progress', '--no-progress', '--atomic']);
  const positionals = [];
  let literal = false;
  for (const arg of command.args) {
    if (!literal && arg === '--') { literal = true; continue; }
    if (!literal && arg.startsWith('-')) {
      if (flags.has(arg) || arg.startsWith('--force-with-lease=')) continue;
      throw new Error('Этот параметр отправки не входит в проверяемую форму; укажи origin и одну текущую рабочую ветку');
    }
    positionals.push(arg);
  }
  if (positionals.length !== 2 || positionals[0] !== 'origin') throw new Error('Отправляй только текущую рабочую ветку: git push origin <ветка>');
  const parts = positionals[1].split(':');
  const local = value => value.replace(/^refs\/heads\//u, '');
  const valid = parts.length === 1 ? local(parts[0]) === branch
    : parts.length === 2 && local(parts[1]) === branch && (parts[0] === 'HEAD' || local(parts[0]) === branch);
  if (!valid) throw new Error('Назначение отправки должно совпадать с текущей рабочей веткой; защищённую основную ветку переписывать нельзя');
}
