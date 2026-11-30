import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const LOCKER_PATH = path.join(os.homedir(), '.agents', 'skill-locker.json');

/** Конфиг локера: ~/.agents/skill-locker.json — читается на каждый вызов, правки применяются сразу. */
export function loadLocker() {
  const defaults = {
    commands: [], hooks: [], skills: [], mcp: [],
    guarded_files: ['skill-locker.json', 'privacy-hook-config.json'],
  };
  try {
    return { ...defaults, ...JSON.parse(fs.readFileSync(LOCKER_PATH, 'utf8')) };
  } catch {
    return defaults;
  }
}

function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function asList(v) { return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; }

function matchPattern(name, pattern) {
  if (pattern.includes('*')) return new RegExp('^' + pattern.split('*').map(escapeRe).join('.*') + '$').test(name);
  return name === pattern;
}

/** Команда совпала как отдельное слово (в т.ч. по пути /path/to/name) */
export function isBlockedCommand(command, locker = loadLocker()) {
  if (typeof command !== 'string') return null;
  for (const name of asList(locker.commands)) {
    const re = new RegExp('(^|[\\s;/\'"])' + escapeRe(name) + '(?=\\s|[\'"]|$)');
    if (re.test(command)) return name;
  }
  return null;
}

export function isBlockedSkill(name, locker = loadLocker()) {
  if (typeof name !== 'string' || !name) return null;
  const candidates = [name, ...name.split(':')];
  for (const pattern of asList(locker.skills)) {
    for (const candidate of candidates) {
      if (matchPattern(candidate, pattern)) return pattern;
    }
  }
  return null;
}

export function isBlockedHook(key, locker = loadLocker()) {
  return asList(locker.hooks).includes(key) ? key : null;
}

export function isBlockedMcp(name, locker = loadLocker()) {
  return asList(locker.mcp).includes(name) ? name : null;
}

/** Защищённые конфиги: агентам читать нельзя (личные данные / управление локером) */
export function isGuardedFile(text, locker = loadLocker()) {
  if (typeof text !== 'string') return null;
  for (const file of asList(locker.guarded_files)) {
    if (text.includes(file)) return file;
  }
  return null;
}
