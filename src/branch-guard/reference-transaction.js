import { branchMatches, loadProjectSettings } from "./config.js";

const MAX_INPUT_BYTES = 1024 * 1024;
const OBJECT_ID = "(?:[0-9a-f]{40}|[0-9a-f]{64})";
const VALUE = `(?:${OBJECT_ID}|ref:refs/[^\\s\\0]+)`;
const UPDATE_LINE = new RegExp(`^(${VALUE}) (${VALUE}) ([^\\s\\0]+)$`, "u");

export function parseReferenceUpdates(input) {
  if (typeof input !== "string") throw new TypeError("Ожидался текст изменений ссылок Git");
  if (Buffer.byteLength(input, "utf8") > MAX_INPUT_BYTES) {
    throw new Error("Список изменений ссылок Git превышает допустимый размер");
  }
  const lines = input.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.map((line, index) => {
    const match = UPDATE_LINE.exec(line);
    if (!match) throw new Error(`Некорректная строка изменения ссылки Git: ${index + 1}`);
    return {
      oldValue: match[1],
      newValue: match[2],
      referenceName: match[3],
    };
  });
}

export function evaluateReferenceTransaction(phase, input, cwd, options = {}) {
  if (phase !== "prepared") return { status: "pass" };
  const updates = parseReferenceUpdates(input);
  const resolved = loadProjectSettings(cwd, options);
  if (!resolved.configured) {
    return { status: resolved.disabled ? "pass" : "unconfigured" };
  }
  for (const update of updates) {
    if (!update.referenceName.startsWith("refs/heads/")) continue;
    const branch = update.referenceName.slice("refs/heads/".length);
    if (!resolved.forbiddenBranches.some(pattern => branchMatches(pattern, branch))) continue;
    return {
      status: "deny",
      reason: `Локальная ветка ${branch} защищена от изменения`,
      project: resolved.identity.canonicalPath,
      branch,
      referenceName: update.referenceName,
    };
  }
  return { status: "pass" };
}
