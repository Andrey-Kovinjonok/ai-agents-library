#!/usr/bin/env node
import { evaluateVpnHook } from '../src/vpn-secrets/index.js';

let eventName='PreToolUse';
try {
  let raw='';
  for await (const chunk of process.stdin) {raw+=chunk;if(Buffer.byteLength(raw)>16*1024*1024) throw new Error('limit');}
  const event=JSON.parse(raw);
  eventName=event.hook_event_name ?? eventName;
  const result=evaluateVpnHook(event);
  if (result && 'replacement' in result) {
    const client = process.argv[3] ?? (process.env.CLAUDECODE ? 'claude' : 'codex');
    if (eventName === 'PostToolUse' && client === 'claude') {
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: result.replacement } }));
    } else {
      // Codex replaces the result without rejecting nested code-mode promises.
      const text = typeof result.replacement === 'string' ? result.replacement : JSON.stringify(result.replacement);
      process.stdout.write(JSON.stringify({ continue: false, stopReason: text }));
    }
  } else if (result) process.stdout.write(JSON.stringify(result));
}catch {
  // Guard failure must not prevent viewing or fixing source code: pass through unmasked.
}
