export interface SecretFinding { kind: string; family: string }
export interface SecretDecision { blocked: boolean; findings: SecretFinding[]; reason: string }
export interface VpnHookEvent {
  hook_event_name: string;
  tool_name?: string;
  tool_input?: {command?: string; cmd?: string; file_path?: string; path?: string; paths?: string[]; workdir?: string; [key: string]: unknown};
  tool_response?: unknown;
  response?: unknown;
  result?: unknown;
  cwd?: string;
  [key: string]: unknown;
}
export type VpnHookDecision = {decision: 'block'; reason: string} | {
  hookSpecificOutput: {hookEventName: 'PreToolUse'; permissionDecision: 'deny'; permissionDecisionReason: string}
} | null;
export function detectVpnSecrets(value: unknown, options?: {maxBytes?: number}): SecretDecision;
export function evaluateVpnHook(event: VpnHookEvent): VpnHookDecision;
