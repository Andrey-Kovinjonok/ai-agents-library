#!/usr/bin/env node
// SKILL-LOCKER PreToolUse: (1) не даёт агентам читать защищённые конфиги,
// (2) блокирует заблокированные команды, (3) блокирует загрузку отключённых скилов.
import fs from 'node:fs';
import { isBlockedCommand, isBlockedSkill, isGuardedFile } from '../src/skill-locker/index.js';

let raw = '';
try { raw = fs.readFileSync(0, 'utf8'); } catch { process.exit(0); }
let event;
try { event = JSON.parse(raw); } catch { process.exit(0); }
if (event.hook_event_name !== 'PreToolUse') process.exit(0);

const input = event.tool_input ?? {};
const deny = (why) => {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: why,
    },
  }));
  process.exit(0);
};

// 1) Защищённые конфиги: ни чтением, ни командой, ни grep'ом
const probe = [input.file_path, input.path, input.command, input.pattern].filter((s) => typeof s === 'string').join('\n');
const guarded = isGuardedFile(probe);
if (guarded) {
  deny('[skill-locker] Файл ' + guarded + ': упоминать путь можно, читать содержимое нельзя — это личный конфиг пользователя (как .env). Правки делает только пользователь вручную.');
}

// 2) Заблокированные команды (shell)
if (typeof input.command === 'string') {
  const blocked = isBlockedCommand(input.command);
  if (blocked) {
    deny('[skill-locker] Команда «' + blocked + '» отключена в ~/.agents/skill-locker.json. Не запускай её и не пытайся обойти через другой путь — это решение пользователя.');
  }
}

// 3) Заблокированные скилы (tool Skill; имя может быть с namespace "ns:name")
if (event.tool_name === 'Skill') {
  const name = input.skill ?? input.skill_name ?? input.command;
  const blocked = isBlockedSkill(name);
  if (blocked) {
    deny('[skill-locker] Скил «' + blocked + '» отключён в ~/.agents/skill-locker.json — не загружать.');
  }
}
process.exit(0);
