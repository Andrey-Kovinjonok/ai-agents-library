#!/usr/bin/env node
import { startBranch } from '../src/branch-guard/start-branch.js';
try {
  const args = process.argv.slice(2);
  if (![1, 3].includes(args.length) || (args.length === 3 && args[1] !== '--from')) throw new Error('Usage: git start-branch <name> [--from <parent>]');
  console.log(JSON.stringify(startBranch(process.cwd(), args[0], { parentBranch: args[2] })));
} catch (error) {
  console.error('git start-branch: ' + error.message);
  process.exitCode = 2;
}
