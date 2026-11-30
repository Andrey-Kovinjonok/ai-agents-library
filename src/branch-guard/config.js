import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findProductProject } from "../project-locations.js";
import { readBranchState, validateParents } from './branch-state.js';

export const PRODUCT = "git-branch-guard";
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const strings = value => Array.isArray(value) && value.every(x => typeof x === "string" && x.length > 0 && !/[\n\r\0]/u.test(x));

export function readJson(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024) throw new Error(`Ожидался обычный небольшой файл: ${file}`);
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function validatePolicy(policy) {
  if (object(policy) && Array.isArray(policy.branchRules)) {
    policy = { ...policy, branchRules: policy.branchRules.map(rule => {
      if (!object(rule) || rule.baseBranch === undefined) return rule;
      const target = `origin/${validateBranchName(rule.baseBranch)}`;
      if (rule.allowedTargets !== undefined && (!strings(rule.allowedTargets) || rule.allowedTargets.length !== 1 || rule.allowedTargets[0] !== target)) throw new Error('Основа исключения противоречит старому allowedTargets');
      return { ...rule, allowedTargets: [target] };
    }) };
  }
  if (policy?.branchParents !== undefined) validateParents(policy.branchParents);
  if (policy?.branchCreation !== undefined) {
    const creation = policy.branchCreation;
    if (!object(creation) || Object.keys(creation).some(key => !['base', 'nameTemplate', 'namePattern'].includes(key))
      || Object.values(creation).some(value => typeof value !== 'string' || !value || /[\n\r\0]/u.test(value))) {
      throw new Error('Некорректная branchCreation: ожидаются base, nameTemplate и namePattern');
    }
    if (creation.namePattern) {
      try { new RegExp('^(?:' + creation.namePattern + ')$'); }
      catch { throw new Error('Некорректный шаблон branchCreation.namePattern'); }
    }
    if (creation.base && Array.isArray(policy.allowedTargets)
      && !policy.allowedTargets.some(target => typeof target === 'string' && target.replace(/^refs\/remotes\//u, '') === creation.base.replace(/^refs\/remotes\//u, ''))) {
      throw new Error('branchCreation.base должна входить в allowedTargets');
    }
  }
  if (!object(policy) || policy.schemaVersion !== 1 || typeof policy.enabled !== "boolean"
    || Object.hasOwn(policy, "forbiddenBranches")
    || !strings(policy.protectedBranches) || !strings(policy.allowedTargets)
    || !Array.isArray(policy.branchRules)
    || !policy.branchRules.every(rule => object(rule) && typeof rule.branch === "string" && rule.branch.length > 0 && strings(rule.allowedTargets))) {
    throw new Error("Некорректная политика веток: forbiddenBranches должен находиться в записи пути config.json; проверь schemaVersion, enabled, protectedBranches, allowedTargets и branchRules");
  }
  return policy;
}

export function validateForbiddenBranches(value) {
  if (!strings(value)) throw new Error("Некорректный forbiddenBranches: ожидался массив непустых имён или шаблонов веток");
  return value;
}

export function validateBranchName(value, label = 'baseBranch') {
  if (typeof value !== 'string' || !value || value.startsWith('-') || value.startsWith('origin/')
    || value.startsWith('refs/') || /[\s~^:?*\[\\\x00-\x1f]/u.test(value)
    || value.includes('..') || value.includes('@{') || value.endsWith('.')
    || value.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.lock'))) {
    throw new Error(`${label} должна быть одним допустимым именем локальной ветки, а не массивом`);
  }
  return value;
}

export function loadProjectSettings(cwd, options = {}) {
  const pathsOptions = { ...options, agentsRoot: options.agentsRoot ?? path.join(options.homeDir ?? os.homedir(), ".agents") };
  const resolved = findProductProject(PRODUCT, cwd, pathsOptions);
  if (!resolved.configured) return resolved;
  if (resolved.config.enabled !== undefined && typeof resolved.config.enabled !== "boolean") {
    throw new Error("Некорректный enabled в общих настройках git-branch-guard");
  }
  if (resolved.config.enabled === false) return { ...resolved, configured: false, disabled: true };
  const baseBranch = resolved.mapping.baseBranch === undefined ? null : validateBranchName(resolved.mapping.baseBranch);
  const additional = validateForbiddenBranches(Object.hasOwn(resolved.mapping, 'forbiddenBranches') ? resolved.mapping.forbiddenBranches : (baseBranch ? [] : undefined));
  return { ...resolved, baseBranch, forbiddenBranches: [...new Set([...(baseBranch ? [baseBranch] : []), ...additional])] };
}

export function normalizePolicy(raw, baseBranch) {
  let normalized = raw;
  if (baseBranch) {
    const expected = `origin/${validateBranchName(baseBranch)}`;
    if (raw.allowedTargets !== undefined && (!strings(raw.allowedTargets) || (raw.allowedTargets.length !== 0 && (raw.allowedTargets.length !== 1 || raw.allowedTargets[0].replace(/^refs\/remotes\//u, '') !== expected)))) {
      throw new Error('baseBranch противоречит старому allowedTargets; основная ветка должна быть одна');
    }
    if (raw.protectedBranches !== undefined && !strings(raw.protectedBranches)) throw new Error('Некорректный protectedBranches');
    normalized = { ...raw, allowedTargets: raw.allowedTargets?.length === 0 ? [] : [expected], protectedBranches: [...new Set([baseBranch, ...(raw.protectedBranches ?? [])])], branchRules: raw.branchRules ?? [] };
  }
  return validatePolicy(normalized);
}

export function loadProjectPolicy(cwd, options = {}) {
  const resolved = loadProjectSettings(cwd, options);
  if (!resolved.configured) return resolved;
  const policyFile = path.join(resolved.projectDirectory, 'policy.json');
  let raw;
  try { raw = readJson(policyFile); }
  catch (error) {
    if (error.code !== 'ENOENT' || !resolved.baseBranch) throw error;
    raw = { schemaVersion: 1, enabled: true };
  }
  const policy = normalizePolicy(raw, resolved.baseBranch);
  const legacyTarget = policy.branchCreation?.base ?? (policy.allowedTargets.length === 1 ? policy.allowedTargets[0] : null);
  const legacyBase = typeof legacyTarget === 'string' && policy.allowedTargets.some(target => target.replace(/^refs\/remotes\//u, '') === legacyTarget.replace(/^refs\/remotes\//u, ''))
    ? /^(?:refs\/remotes\/)?origin\/(.+)$/u.exec(legacyTarget)?.[1] : null;
  const baseBranch = resolved.baseBranch ?? legacyBase ?? null;
  const state = readBranchState(resolved.projectDirectory);
  policy.branchParents = validateParents({ ...Object.fromEntries(Object.entries(state.branches).map(([name, value]) => [name, value.parentBranch])), ...(policy.branchParents ?? {}) });
  policy.stackRoots = Object.fromEntries(Object.entries(state.branches).map(([name, value]) => [name, value.rootBranch]));
  policy.stackRecords = state.branches;
  policy.baseBranch = baseBranch;
  policy.protectedBranches = [...new Set([...policy.protectedBranches, ...resolved.forbiddenBranches])];
  policy.defaultRebaseDisabled = policy.allowedTargets.length === 0;
  return { ...resolved, baseBranch, policy, policyFile, state };
}

export function branchMatches(pattern, value) {
  let regex = '^';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*') regex += '.*';
    else if (c === '?') regex += '.';
    else if (c === '[') {
      const end = pattern.indexOf(']', i + 1);
      if (end < 0) regex += '\\[';
      else { const content = pattern.slice(i + 1, end); regex += '[' + (content.startsWith('!') ? '^' + content.slice(1) : content) + ']'; i = end; }
    } else regex += c.replace(/[\\^$+?.()|{}\[\]]/g, '\\$&');
  }
  try { return new RegExp(regex + '$', 'su').test(value); } catch { return false; }
}

export function targetsForBranch(policy, branch) {
  const exact = policy.branchRules.filter(rule => rule.branch === branch);
  const matched = exact.length ? exact : policy.branchRules.filter(rule => branchMatches(rule.branch, branch));
  if (!matched.length) {
    if (policy.defaultRebaseDisabled) return [];
    const parent = policy.branchParents?.[branch];
    return parent ? [parent === (policy.stackRoots?.[branch] ?? policy.baseBranch) ? `origin/${parent}` : parent] : policy.allowedTargets;
  }
  const canonical = value => JSON.stringify([...new Set(value)].sort());
  if (matched.some(rule => canonical(rule.allowedTargets) !== canonical(matched[0].allowedTargets))) {
    throw new Error(`Противоречащие правила для ветки ${branch}`);
  }
  return matched[0].allowedTargets;
}
