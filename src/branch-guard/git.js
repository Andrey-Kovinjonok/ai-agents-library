import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export function gitValue(cwd, args) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"], timeout: 3000, maxBuffer: 128 * 1024 }).trim();
  } catch { return null; }
}

export function currentBranch(cwd) {
  return gitValue(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
}

export function resolveCommit(cwd, name) {
  if (typeof name !== "string" || !name || name.startsWith("-") || /[\n\r\0]/u.test(name)) {
    throw new Error("Не задана однозначная ссылка на основу");
  }
  const possibilities = name.startsWith("refs/") ? [name] : [
    `refs/heads/${name}`, `refs/tags/${name}`, `refs/remotes/${name}`,
    `refs/remotes/${name}/HEAD`,
  ];
  const matches = possibilities.filter(ref => gitValue(cwd, ["show-ref", "--verify", "--hash", ref]) !== null);
  if (matches.length > 1) throw new Error(`Неоднозначное имя основы: ${name}; укажи полную ссылку`);
  const oid = gitValue(cwd, ["rev-parse", "--verify", "--end-of-options", `${name}^{commit}`]);
  if (!oid) throw new Error(`Основа не найдена в локальных ссылках: ${name}`);
  return { oid, ref: matches[0] ?? null, input: name };
}

export function upstream(cwd, branch) {
  return gitValue(cwd, ["rev-parse", "--symbolic-full-name", "--verify", "--end-of-options", `${branch}@{upstream}`]);
}

export function activeRebase(cwd) {
  for (const kind of ["rebase-merge", "rebase-apply"]) {
    const dir = gitValue(cwd, ["rev-parse", "--git-path", kind]);
    if (!dir) continue;
    const absolute = path.resolve(cwd, dir);
    if (!fs.existsSync(absolute)) continue;
    const read = name => {
      const file = path.join(absolute, name);
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) throw new Error("Некорректное состояние перебазирования");
      return fs.readFileSync(file, "utf8").trim();
    };
    return { branch: read("head-name").replace(/^refs\/heads\//u, ""), target: read("onto") };
  }
  throw new Error("Нет состояния начатого перебазирования для проверки продолжения");
}
