# ai-agents-library

Русская версия: [README.md](README.md)

A shared Node.js library for our local agent tooling. This is not a "path
library": `project-locations` is merely the first reusable module. Following
shared capabilities must be added as separate modules unless they belong to a
single concrete product.

## Project data location module

Shared branch protection: `docs/branch-guard.md`. Implementation lives in
`src/branch-guard`, project settings in `~/.agents`, legacy entry points work
as wrappers.

The module gives GitNexus, CodeGraph and future products a single way to:

- determine one canonical project for the main Git copy, an additional Git
  working folder and symbolic links;
- build a readable project alias;
- find a dedicated folder and a dedicated `config.json` of a concrete product;
- safely create a link between the real path and the product folder;
- re-read the setting on every invocation without restarting running agents.

For example, the path:

```text
~/WORK/OF/frontend
```

yields the alias:

```text
frontend_of_work_andreykovinenok
```

GitNexus and CodeGraph use the same alias but never mix their data:

```text
~/.agents/skills/
├── git-nexus/
│   ├── config.json
│   └── projects/
│       └── frontend_of_work_andreykovinenok/
└── codegraph/
    ├── config.json
    └── projects/
        └── frontend_of_work_andreykovinenok/
```

Every product keeps its own settings file. There is no shared project list
across products. The minimal shared part of the file looks like this:

```json
{
  "schemaVersion": 1,
  "projects": {
    "~/WORK/OF/frontend": {
      "directory": "projects/frontend_of_work_andreykovinenok"
    }
  }
}
```

A product may keep its own fields nearby. For example, it can list legacy
locations and mark them with an `ask` rule — "ask the user before cleanup".
The library preserves unknown fields as-is, but it never deletes anything from
legacy locations itself and provides no deletion command.

## Usage

```js
import {
  ensureProductProject,
  findProductProject,
  resolveProductProject,
} from "ai-agents-library";

const prepared = await ensureProductProject("git-nexus", process.cwd());
console.log(prepared.projectDirectory);

// Every invocation re-reads config.json from disk.
const current = resolveProductProject("git-nexus", process.cwd());
console.log(current.mapping);

// For optional adoption a missing record is a normal result.
const optional = findProductProject("git-nexus", process.cwd());
if (!optional.configured) console.log(optional.reason);
```

`ensureProductProject` is the only operation of the first module that creates
data. It writes only under the passed `.agents` root, blocks escaping through
a symbolic link and serializes concurrent `config.json` modifications.

## Shared branch selection for indexing

The `branch-targets` module processes a product list of targets:

```json
{
  "targetsVersion": 2,
  "targets": ["__CURERNT__", "origin/beta"]
}
```

`__CURERNT__` is the exact special designation of the currently selected
branch. `current`, `Current` and `CURRENT` are ordinary names of real
branches. A real branch named `__CURERNT__` is referenced by the full ref
`refs/heads/__CURERNT__`. The pointer resolves to the present name on every
invocation.

The library never runs Git or indexers, never writes configs and never deletes
indexes. The product passes fresh knowledge about its working folder and gets
concrete local/remote branches without duplicates. The legacy format requires
an explicit migration.

[Format and examples](docs/branch-targets.md).
[Connectivity check of the three tools](docs/tool-integration-audit-2026-09-06.md).
[Analyzer routing rules](docs/code-analysis-routing.md).
The module is wired in the dedicated external runs of our GitNexus and
CodeGraph branches. Graphify is still awaiting implementation. The historical
audit linked above describes the state before that wiring; current limitations
live in agent/README.md of each tool.

## Shared JSON-line messaging with a child process

JsonLinePeer and spawnJsonLinePeer are exported from the library main module.
They carry requests and responses as JSON lines (JavaScript Object Notation —
a text format of structured data), correlate responses with request ids and
close only their own child process.

This shared code is used by the new external entries of GitNexus and CodeGraph.
The library never picks a project, index, branch or engine. The explicit child
environment, allowed operations and privacy settings are owned by the product.

[Contracts and limits of the shared exchange](docs/json-line-rpc.md).

## The `approval-continuation` skill

`approval-continuation` is the first consumer of the shared library functions.
Its Node.js implementation:

- re-reads settings on every event without restarting agents;
- approves only two structurally verifiable classes of commands and never
  allows arbitrary `npm test` by its name alone;
- keeps observations in a dedicated product folder with a readable project
  alias;
- writes no service files into the working project;
- installs a single canonical skill plus symbolic links for selected agents,
  preserving foreign settings and project data.

The code is ready, but the skill itself is never installed automatically. The
data format, the list of executable scenarios, the standalone install command
and the diagnostics procedure are described in
[docs/approval-continuation.md](docs/approval-continuation.md).

## Ownership boundaries

- The library owns shared functions, types and safety checks.
- Every product owns its `config.json` and the contents of its project folders.
- Our GitNexus and CodeGraph branches own indexes, branches, base index copying
  and its incremental completion.
- The working project is passed only as an input path. The library never creates
  `AGENTS.md`, `CLAUDE.md`, `.agents`, `.claude`, plans or indexes inside it.
- AI-POOL takes no part in this integration.
- Upstream GitNexus and CodeGraph branches must not adopt this library; the
  integration is intended for our branches only.

## Testing

The package has no third-party dependencies. An installed Node.js 20 or newer
is enough:

```sh
npm test
```

The tests use only temporary folders and never write into the real user home.
`npm test` installs nothing.

## Repository and adoption

The package is designed to be adopted from our Git repository by an immutable
release tag, starting with `v0.0.1`. That gives GitNexus, CodeGraph and other
agent products one reproducible library version without binding to a local
machine path.

Repository:

```text
https://github.com/Andrey-Kovinjonok/ai-agents-library-
```

Clone:

```sh
git clone https://github.com/Andrey-Kovinjonok/ai-agents-library-.git
```

Step-by-step creation of the remote repository, the first push and the
dependency format are described in
[docs/git-repository-setup.md](docs/git-repository-setup.md).
The local `.ai-design` folder is not published: it holds a working journal and
absolute environment paths.

## License

The project is distributed under the [MIT license](LICENSE): the code may be
used, modified and distributed as long as the license text and the copyright
notice are preserved.

## Connection secret protection against the agent context

The shared detector and the Codex handler are part of this library.

```js
import { detectVpnSecrets, evaluateVpnHook } from "ai-agents-library/vpn-secrets";
```

Install from the library folder: `node bin/install-vpn-secret-guard.js`.
Package commands: `vpn-secret-guard-hook`, `install-vpn-secret-guard`.
Handler files are placed in `~/.agents/hooks/vpn-secret-guard/`.
After registration open `/hooks` in Codex and confirm the new pre- and
post-invocation handlers. Without confirmation Codex skips their runs.
That is a mandatory confirmation by the environment itself; the installer
never fakes trust.

Tests: `node --test test/vpn-secret-guard*.test.js`.
Protection boundaries: `docs/vpn-secret-guard.md` (in Russian).
