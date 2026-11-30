import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { ensureProductProject, updateProductProject } from "ai-agents-library/project-locations";

export const fixtureEnvironment = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Guard fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Guard fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

export function git(cwd, args, input) {
  return execFileSync("git", args, {
    cwd, input, encoding: "utf8", env: fixtureEnvironment,
    stdio: ["pipe", "pipe", "pipe"],
  }).trim();
}

export async function fixture(t) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "branch-guard-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const homeDir = path.join(temp, "home", "tester");
  const agentsRoot = path.join(homeDir, ".agents");
  const repository = path.join(homeDir, "WORK", "OF", "frontend");
  fs.mkdirSync(repository, { recursive: true });
  git(repository, ["init", "-q"]);
  const tree = git(repository, ["mktree"], "");
  const main = git(repository, ["commit-tree", tree, "-m", "main fixture"]);
  const beta = git(repository, ["commit-tree", tree, "-p", main, "-m", "beta fixture"]);
  const head = git(repository, ["commit-tree", tree, "-p", beta, "-m", "feature fixture"]);
  for (const [ref, sha] of Object.entries({
    "refs/remotes/origin/main": main,
    "refs/remotes/origin/beta": beta,
    "refs/heads/main": main,
    "refs/heads/beta": beta,
    "refs/heads/feature/test": head,
  })) git(repository, ["update-ref", ref, sha]);
  git(repository, ["symbolic-ref", "HEAD", "refs/heads/feature/test"]);
  git(repository, ["config", "remote.origin.url", repository]);
  git(repository, ["config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"]);
  git(repository, ["config", "branch.feature/test.remote", "origin"]);
  git(repository, ["config", "branch.feature/test.merge", "refs/heads/beta"]);
  const options = { homeDir, agentsRoot };
  await ensureProductProject("git-branch-guard", repository, options);
  const forbiddenBranches = ["main", "beta"];
  const mapping = await updateProductProject("git-branch-guard", repository, { forbiddenBranches }, options);
  const policyFile = path.join(mapping.projectDirectory, "policy.json");
  const policy = {
    schemaVersion: 1, enabled: true,
    protectedBranches: ["main", "beta"],
    allowedTargets: ["origin/beta"], branchRules: [],
  };
  const savePolicy = (value) => fs.writeFileSync(policyFile, JSON.stringify(value));
  savePolicy(policy);
  return { temp, homeDir, agentsRoot, repository, options, mapping, policyFile,
    policy, forbiddenBranches, savePolicy, main, beta, head };
}

export function payload(command, cwd) {
  return { hook_event_name: "PreToolUse", tool_name: "Bash", cwd,
    tool_input: { command } };
}
