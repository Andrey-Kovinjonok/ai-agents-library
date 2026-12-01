#!/usr/bin/env node
try {
  const { evaluateBranchGuard, codexDecision } = await import('../src/branch-guard/hook.js');
  const { branchProtection } = await import('../src/branch-guard/protection.js');
  if (process.argv[2] === '--check-branch') {
    if (process.argv.length < 5) throw new Error('Не заданы папка и ветка');
    const options = {};
    for (let i = 5; i < process.argv.length; i += 2) {
      const key = process.argv[i], value = process.argv[i + 1];
      if (!value) throw new Error('Не задан параметр проверки');
      if (key === '--agents-root') options.agentsRoot = value;
      else if (key === '--user-home') options.homeDir = value;
      else throw new Error('Неизвестный параметр проверки');
    }
    console.log(JSON.stringify(branchProtection(process.argv[3], process.argv[4], options)));
  } else {
  const options = { legacyFallback: true };
  for (let i = 2; i < process.argv.length; i += 2) {
    const key = process.argv[i], value = process.argv[i + 1];
    if (!value) throw new Error('Не задан параметр запуска');
    if (key === '--agents-root') options.agentsRoot = value;
    else if (key === '--user-home') options.homeDir = value;
    else throw new Error('Неизвестный параметр запуска');
  }
  let input = '';
  for await (const chunk of process.stdin) {
    input += chunk;
    if (Buffer.byteLength(input) > 1024 * 1024) throw new Error('Слишком большое событие');
  }
  const decision = codexDecision(evaluateBranchGuard(JSON.parse(input), options));
  if (decision) console.log(JSON.stringify(decision));
  }
} catch {
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Не удалось проверить команду; проверь настройки общей защиты веток' } }));
}
