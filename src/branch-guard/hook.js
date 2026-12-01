import { branchMatches, loadProjectPolicy, loadProjectSettings } from "./config.js";
import { currentBranch } from "./git.js";
import { shellGitCommands } from "./shell.js";
import { checkRebase, pullUsesRebase } from "./policy.js";
import { branchDenialMessage, branchProtection } from './protection.js';
import { gitValue } from './git.js';
import { checkPush } from './push.js';
import { checkCreationCommand } from './creation-command.js';

export function evaluateBranchGuard(payload, options = {}) {
  if (!payload || payload.hook_event_name !== "PreToolUse") return { status:"pass" };
  const input = payload.tool_input ?? {};
  const command = input.command ?? input.cmd;
  const cwd = input.workdir ?? input.cwd ?? payload.cwd;
  if (typeof command !== "string" || typeof cwd !== "string") return { status:"pass" };
  let invocations;
  try { invocations = shellGitCommands(command, cwd); }
  catch (error) { return /\bgit\b[\s\S]*\b(?:commit|push|rebase|pull)\b/u.test(command) ? {status:"deny",reason:error.message} : {status:"pass"}; }
  let unconfigured = false;
  for (const invocation of invocations) {
    try { checkCreationCommand(invocation); }
    catch (error) { return { status: 'deny', reason: error.message }; }
    const checksCommit = ['commit', 'push'].includes(invocation.subcommand);
    const checksRebase = invocation.subcommand === "rebase"
      || (invocation.subcommand === "pull" && pullUsesRebase(invocation));
    if (!checksCommit && !checksRebase) continue;
    if (invocation.args.length === 1 && invocation.subcommand === "rebase" && ["--abort", "--quit", "--show-current-patch", "--edit-todo"].includes(invocation.args[0])) continue;
    if (invocation.error) return {status:"deny", reason:invocation.error};
    let resolved;
    try {
      if (checksCommit) {
        resolved = loadProjectSettings(invocation.cwd, options);
        if (!resolved.configured) {
          if (!resolved.disabled) {
            unconfigured = true;
            if (options.legacyFallback) {
              const branch = currentBranch(invocation.cwd);
              const localMain = invocation.subcommand === 'commit' && branch === 'main' && gitValue(invocation.cwd, ['remote']) === '';
              if (!localMain && branchProtection(invocation.cwd, branch, options).forbidden) return { status: 'deny', reason: branchDenialMessage(branch) };
              if (invocation.subcommand === 'push') checkPush(invocation, branch);
            }
          }
          continue;
        }
        const branch = currentBranch(invocation.cwd);
        if (branch !== null && resolved.forbiddenBranches.some(pattern => branchMatches(pattern, branch))) {
          return {status:"deny", reason:branchDenialMessage(branch), project:resolved.identity.canonicalPath};
        }
        if (invocation.subcommand === 'push') checkPush(invocation, branch);
        continue;
      }
      resolved = loadProjectPolicy(invocation.cwd, options);
      checkRebase(invocation, resolved.configured && resolved.policy.enabled ? resolved.policy : null);
      if (!resolved.configured && !resolved.disabled) unconfigured = true;
    } catch (error) {
      return {status:"deny", reason:error.message, project:resolved?.identity.canonicalPath ?? invocation.cwd};
    }
  }
  return {status:unconfigured ? "unconfigured" : "pass"};
}

export function codexDecision(result) {
  if (result.status !== "deny") return null;
  return {hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"deny",
    permissionDecisionReason:`git-branch-guard: ${result.reason}${result.project ? `\nПроект: ${result.project}` : ""}`}};
}
