import path from "node:path";
import { gitValue } from "./git.js";

// A bounded shell reader, not a shell interpreter. It never expands variables,
// invokes aliases, follows script files or executes the supplied command.
export function tokenize(command) {
  const tokens = [];
  let value = "", started = false, dynamic = false, quote = null;
  const flush = () => { if (started) tokens.push({ value, dynamic }); value = ""; started = false; dynamic = false; };
  for (let i = 0; i < command.length; i++) {
    const char = command[i];
    if (quote === "'") { if (char === "'") quote = null; else value += char; continue; }
    if (char === "\\") {
      const next = command[++i];
      if (next === undefined) throw new Error("Незавершённое экранирование в команде");
      if (next !== "\n") { value += next; started = true; }
      continue;
    }
    if (quote === '"') {
      if (char === '"') quote = null;
      else { value += char; if (char === "$" || char === "`") dynamic = true; }
      continue;
    }
    if (char === "'" || char === '"') { quote = char; started = true; continue; }
    if (char === "#" && !started) { while (i < command.length && command[i] !== "\n") i++; if (i === command.length) break; }
    const current = command[i];
    if (current === "\n" || ";&|()< >".includes(current) && current !== " ") {
      flush();
      let op = current;
      if ((current === "&" || current === "|") && command[i+1] === current) op += command[++i];
      tokens.push({ op });
    } else if (/\s/u.test(current)) flush();
    else { value += current; started = true; if ("$`*?[]".includes(current)) dynamic = true; }
  }
  if (quote) throw new Error("Незакрытая кавычка в команде");
  flush();
  return tokens;
}

const READ_ONLY = new Set(["status", "log", "show", "diff", "rev-parse", "show-ref", "for-each-ref", "merge-base", "ls-files", "ls-tree", "remote"]);
const GIT_OPTIONS = new Set(["--no-pager", "--paginate", "--no-optional-locks", "--no-replace-objects"]);

export function shellGitCommands(command, startDirectory, depth = 0) {
  if (depth > 5 || command.length > 128 * 1024) throw new Error("Слишком сложная составная команда");
  const tokens = tokenize(command);
  const segments = [];
  let words = [];
  for (const token of [...tokens, {op:"end"}]) {
    if (token.op) { if (words.length) segments.push({words,op:token.op}); words = []; }
    else words.push(token);
  }
  const results = [];
  let cwd = startDirectory, previousMutation = false, uncertainty = null;
  for (const segment of segments) {
    let parts = [...segment.words], prefixError = null;
    while (parts.length && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(parts[0].value)) {
      const assignment = parts.shift().value;
      if (/^(GIT_|PATH=)/u.test(assignment)) prefixError = "Команда меняет окружение Git; выполни проверяемую операцию отдельной явной командой";
    }
    if (!parts.length) continue;
    if (parts[0].value === "env") {
      parts.shift();
      while (parts.length && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(parts[0].value)) {
        if (/^(GIT_|PATH=)/u.test(parts.shift().value)) prefixError = "Переопределение окружения Git не проверяется";
      }
    }
    if (["command", "exec"].includes(parts[0]?.value)) { parts.shift(); if (parts[0]?.value === "--") parts.shift(); }
    const executable = path.basename(parts[0]?.value ?? "");
    if (["sh", "bash", "zsh", "dash"].includes(executable)) {
      const index = parts.findIndex(part => /^-[a-z]*c[a-z]*$/u.test(part.value));
      if (index > 0 && parts[index+1]) {
        if (parts[index+1].dynamic) { uncertainty = "Подстановка во вложенной оболочке"; continue; }
        const nested = shellGitCommands(parts[index+1].value, cwd, depth+1);
        for (const item of nested) results.push({...item, error:item.error ?? prefixError ?? uncertainty,
          previousMutation: item.previousMutation || previousMutation});
        if (nested.some(item => !READ_ONLY.has(item.subcommand))) previousMutation = true;
      }
      continue;
    }
    if (executable === "cd") {
      const args = parts.slice(1).filter(part => part.value !== "--");
      if (args.length !== 1 || args[0].dynamic || !["&&", ";", "\n", "end"].includes(segment.op)) {
        uncertainty = "Неоднозначное изменение рабочей папки; используй git -C с явным путём";
      } else cwd = path.resolve(cwd, args[0].value);
      continue;
    }
    if (executable !== "git") {
      if (["if", "then", "else", "while", "do", "sudo"].includes(executable)) {
        const position = parts.findIndex(part => path.basename(part.value) === "git");
        if (position < 0) continue;
        parts = parts.slice(position);
        prefixError = "Условное или привилегированное выполнение: используй отдельную явную команду Git";
      } else continue;
    }
    let index = 1, gitCwd = cwd, error = prefixError ?? uncertainty;
    const overrides = [];
    while (index < parts.length && parts[index].value.startsWith("-")) {
      const option = parts[index++];
      if (option.value === "-C") {
        const directory = parts[index++];
        if (!directory || directory.dynamic) error = "Рабочая папка Git задана подстановкой";
        else gitCwd = path.resolve(gitCwd, directory.value);
      } else if (option.value === "-c") {
        const entry = parts[index++];
        if (!entry || entry.dynamic) error = "Неоднозначная настройка Git в команде";
        else overrides.push(entry.value);
      } else if (!GIT_OPTIONS.has(option.value)) {
        error = `Глобальный параметр ${option.value} требует отдельной проверки`;
        if (["--git-dir", "--work-tree", "--config-env"].includes(option.value)) index++;
      }
    }
    let subcommand = parts[index++]?.value;
    if (!subcommand) continue;
    let args = parts.slice(index);
    for (let aliasDepth = 0; aliasDepth < 5; aliasDepth++) {
      if (["rebase", "pull"].includes(subcommand) || READ_ONLY.has(subcommand)) break;
      const inline = overrides.find(entry => entry.startsWith(`alias.${subcommand}=`));
      const alias = inline ? inline.slice(inline.indexOf("=")+1) : gitValue(gitCwd, ["config", "--get", `alias.${subcommand}`]);
      if (!alias) break;
      if (alias.startsWith("!")) {
        if (/\b(?:rebase|pull)\b/u.test(alias)) { subcommand = "rebase"; error = "Исполняемый псевдоним Git: используй явную команду"; }
        break;
      }
      const expanded = tokenize(alias);
      if (expanded.some(token => token.op || token.dynamic)) { subcommand = "rebase"; error = "Сложный псевдоним Git не проверяется"; break; }
      subcommand = expanded.shift()?.value;
      args = [...expanded, ...args];
      if (inline) error = "Псевдоним задан внутри операции; используй явную команду Git";
      if (aliasDepth === 4) error = "Слишком много вложенных псевдонимов Git";
    }
    results.push({ cwd:gitCwd, subcommand, args:args.map(part=>part.value),
      dynamic:args.some(part=>part.dynamic), error, overrides, previousMutation });
    if (!READ_ONLY.has(subcommand)) previousMutation = true;
  }
  return results;
}
