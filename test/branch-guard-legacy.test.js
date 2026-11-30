import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { fixture, git, fixtureEnvironment } from './branch-guard-fixtures.js';

test('installed Claude legacy guard checks branch before consuming its permission', {
  skip: process.env.AI_AGENTS_LEGACY_GUARD_PATH ? false : 'Set AI_AGENTS_LEGACY_GUARD_PATH to explicitly test an external installation',
}, async t => {
  const f = await fixture(t);
  const cli = fileURLToPath(new URL('../bin/git-branch-guard-hook.js', import.meta.url));
  const hook = process.env.AI_AGENTS_LEGACY_GUARD_PATH;
  const code = `import contextlib,importlib.util,io,json,sys\nfrom unittest.mock import patch\nx=json.load(sys.stdin)\nspec=importlib.util.spec_from_file_location('guard',sys.argv[1])\nm=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)\noriginal=m.subprocess.run\nconsumed=[]\ndef run(args,**kw):\n if args[0]=='node' and args[1].endswith('git-branch-guard-hook.js'):\n  args=['node',sys.argv[2],'--user-home',x['home'],'--agents-root',x['agents']]\n return original(args,**kw)\ndef consume(cwd,kind):\n consumed.append(kind);return True\npayload={'tool_name':'Bash','cwd':x['repo'],'tool_input':{'command':'git commit -m fixture'}}\nwith patch.object(m.sys,'stdin',io.StringIO(json.dumps(payload))),patch.object(m.subprocess,'run',side_effect=run),patch.object(m,'_consume_marker',side_effect=consume),contextlib.redirect_stderr(io.StringIO()):\n try: result=m.main()\n except SystemExit as e: result=e.code\nprint(json.dumps({'code':result,'consumed':consumed}))`;
  const evaluate = () => JSON.parse(execFileSync('python3', ['-B', '-c', code, hook, cli], {
    input: JSON.stringify({ home: f.homeDir, agents: f.agentsRoot, repo: f.repository }),
    encoding: 'utf8', env: fixtureEnvironment,
  }));
  git(f.repository, ['symbolic-ref', 'HEAD', 'refs/heads/beta']);
  assert.deepEqual(evaluate(), { code: 2, consumed: [] });
  git(f.repository, ['update-ref', 'refs/heads/hotfix/manual', f.main]);
  git(f.repository, ['symbolic-ref', 'HEAD', 'refs/heads/hotfix/manual']);
  assert.deepEqual(evaluate(), { code: 0, consumed: ['commit'] });
});
