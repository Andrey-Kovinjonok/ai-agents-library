import type { AgentProductPathsOptions, ProjectIdentityOptions } from '../project-locations.js';

export interface BranchOptions extends AgentProductPathsOptions, ProjectIdentityOptions {
  parentBranch?: string;
  legacyFallback?: boolean;
  gitEnvironment?: NodeJS.ProcessEnv;
}
export interface BranchRecord { parentBranch: string; rootBranch: string; forkCommit: string }
export interface BranchCreationPlan {
  base: string; parentBranch: string; rootBranch: string; startPoint: string;
  remoteParent: boolean; nameTemplate: string | null; namePattern: string | null;
  forbiddenBranches: string[];
}
export type BranchDecision = { status: 'pass' | 'unconfigured' }
  | { status: 'deny'; reason: string; project?: string };
export function creationPlan(cwd: string, name: string, options?: BranchOptions): BranchCreationPlan;
export function startBranch(cwd: string, name: string, options?: BranchOptions): BranchRecord & { branch: string };
export function evaluateBranchGuard(payload: Record<string, unknown>, options?: BranchOptions): BranchDecision;
export function evaluateReferenceTransaction(phase: string, input: string, cwd: string, options?: BranchOptions): BranchDecision;
export function branchProtection(cwd: string, branch: string | null, options?: BranchOptions): { forbidden: boolean; message: string | null };
export function branchDenialMessage(branch: string | null): string;
export function branchMatches(pattern: string, branch: string): boolean;
export function validateBranchName(value: unknown, label?: string): string;
