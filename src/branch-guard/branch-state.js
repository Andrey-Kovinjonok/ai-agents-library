import fs from 'node:fs';
import path from 'node:path';
import { readJson, validateBranchName } from './config.js';

export function validateParents(parents) {
  if (!parents || typeof parents !== 'object' || Array.isArray(parents)) throw new Error('Некорректный список родителей веток');
  for (const [child, parent] of Object.entries(parents)) {
    validateBranchName(child, 'Имя рабочей ветки');
    validateBranchName(parent, 'Родительская ветка');
    const visited = new Set([child]);
    let current = parent;
    while (Object.hasOwn(parents, current)) {
      if (visited.has(current)) throw new Error('Обнаружен цикл родительских веток');
      visited.add(current);
      current = parents[current];
    }
    if (visited.has(current)) throw new Error('Обнаружен цикл родительских веток');
  }
  return parents;
}

export function readBranchState(directory) {
  const file = path.join(directory, 'branch-state.json');
  if (!fs.existsSync(file)) return { version: 1, branches: {} };
  const state = readJson(file);
  if (state?.version !== 1 || !state.branches || typeof state.branches !== 'object' || Array.isArray(state.branches)) throw new Error('Некорректный branch-state.json');
  for (const [name, value] of Object.entries(state.branches)) {
    validateBranchName(name, 'Имя рабочей ветки');
    validateBranchName(value?.parentBranch, 'Родительская ветка');
    validateBranchName(value?.rootBranch, 'Корневая ветка');
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(value?.forkCommit ?? '')) throw new Error('Некорректный коммит создания ветки');
  }
  return state;
}

export function writeBranchState(directory, state) {
  const file = path.join(directory, 'branch-state.json');
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(state, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  fs.renameSync(temporary, file);
}
