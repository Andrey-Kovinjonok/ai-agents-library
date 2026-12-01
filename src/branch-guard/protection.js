import { branchMatches, loadProjectSettings } from './config.js';
import { gitValue } from './git.js';

export function branchDenialMessage(branch) {
  return `Коммит и отправка в защищённую ветку ${branch || '(ветка не определена)'} запрещены. Агент должен сам создать рабочую ветку через git start-branch <имя> от свежей baseBranch проекта; родителя цепочки берут из настройки или явно указывают --from <ветка>. Имя берут из branchCreation.nameTemplate/namePattern либо существующих имён; номер задачи не выдумывают. baseBranch — одна строка и автоматически защищена; forbiddenBranches добавляет другие запреты. Затем агент продолжает уже разрешённый коммит без повторного запроса на создание ветки. Существующую рабочую ветку, включая вручную созданную ветку исправления от main, пересоздавать не нужно. Защиту основной ветки не отключать.`;
}

export function branchProtection(cwd, branch, options = {}) {
  if (!branch || gitValue(cwd, ['rev-parse', '--git-common-dir']) === null) return { forbidden: true, message: branchDenialMessage(branch) };
  const resolved = loadProjectSettings(cwd, options);
  const patterns = resolved.configured ? resolved.forbiddenBranches : resolved.disabled ? [] : ['main', 'beta'];
  const forbidden = patterns.some(pattern => branchMatches(pattern, branch));
  return { forbidden, message: forbidden ? branchDenialMessage(branch) : null };
}
