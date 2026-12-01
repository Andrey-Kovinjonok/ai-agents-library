import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { evaluatePrivacyEvent, FAILURE_REASON } from './index.js';

export function runPrivacyHook() {
  try {
    const event = JSON.parse(fs.readFileSync(0, 'utf8'));
    if (process.argv[2] && event.hook_event_name !== process.argv[2]) throw new Error('Wrong privacy event');
    let transportProtected = false;
    if (process.env.AGENT_PRIVACY_HEALTH_URL) {
      const url = new URL(process.env.AGENT_PRIVACY_HEALTH_URL);
      if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !/^\/[a-f0-9]{48}\/health$/.test(url.pathname)) throw new Error('Invalid local transport');
      const check = spawnSync('/usr/bin/curl', ['--silent', '--noproxy', '*', '--max-time', '1', url.href], { encoding: 'utf8', timeout: 1500, maxBuffer: 1024 });
      if (check.status !== 0 || check.stdout !== 'ready') throw new Error('Local transport unavailable');
      transportProtected = true;
    }
    const client = process.argv[3] ?? (process.env.CLAUDECODE ? 'claude' : 'codex');
    const result = evaluatePrivacyEvent(event, { transportProtected, client });
    if (!result) return;
    if (event.hook_event_name === 'PreToolUse') {
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: result.reason } }));
    } else if (event.hook_event_name === 'PostToolUse') {
      if ('replacement' in result && client === 'claude') {
        process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: result.replacement } }));
      } else {
        const text = 'replacement' in result
          ? (typeof result.replacement === 'string' ? result.replacement : JSON.stringify(result.replacement))
          : result.reason;
        // Codex replaces the result without rejecting nested code-mode promises.
        process.stdout.write(JSON.stringify({ continue: false, stopReason: text }));
      }
    } else if (event.hook_event_name === 'Stop') {
      // Do not ask the model to regenerate endlessly. Stop cannot rewrite an
      // already streamed reply; a client-side display/request filter is needed.
      process.stdout.write(JSON.stringify({ continue: false }));
    } else {
      if (client === 'claude') {
        // Claude UPS: documented block path — JSON stdout; reason is our own static
        // text (never contains private values), and the supervisor relays stdout verbatim.
        process.stdout.write(JSON.stringify({ decision: 'block', reason: result.reason }));
        return;
      }
      process.stderr.write(result.reason + '\n');
      process.exitCode = 2;
    }
  } catch {
    process.stderr.write(FAILURE_REASON + '\n');
    process.exitCode = 2;
  }
}
