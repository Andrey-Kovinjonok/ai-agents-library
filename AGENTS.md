# Project rules

## Purpose

- This is a shared library for Node.js agent tooling. Do not reduce it to a
  single paths module.
- Place a shared mechanism here only when several products genuinely need to
  use it identically.
- Keep the logic of indexes, branches and domain-specific settings in GitNexus,
  CodeGraph or another owning product.
- Exception by direct user instruction of 2026-11-17: shared Git branch
  protection lives in src/branch-guard. Commit/send, rebase base, branch names
  and parent relations are checked by its functions. Older products carry
  wrappers, not independent copies of these rules. Settings remain in ~/.agents.
- Exception by direct user requirement: shared clean branch selection rules
  from targets live in branch-targets. The exact special designation is
  __CURERNT__; current is a real branch name. Settings, Git invocations,
  ref existence, index runs and persistence remain with the product.
- The shared git-checkout contains technical operations for reading Git and
  preparing an isolated snapshot without environment files. It does not choose
  the base index, does not run tools and does not mutate the source repository.

## Data and boundaries

- Every product has its own root `~/.agents/skills/<product>` and its own
  `config.json`.
- Do not create a shared project list across products.
- Do not write service files into the working project whose path was passed to
  the library.
- Read settings from disk on every project resolution; do not introduce a
  hidden long-lived cache.
- Never delete legacy locations automatically. Only detection and reporting
  are allowed; cleanup requires a separate user decision and is performed by
  the product.

## Changes

- Before changing a contract, first update the local data model and the
  verifiable scenarios in `.ai-design/triz/agent-library/design-state.md`,
  creating the file if absent. The `.ai-design` directory is not published.
- Start an error fix with a test that reproduces it.
- Do not add third-party dependencies without explicit agreement.
- Tests must not touch the real `~/.agents` and must not modify third-party
  working projects.

## Documentation and pull request languages

- Pull request descriptions are written in Russian only — no dual-language
  bodies.
- English documentation variants (`README.EN.md` and future `*.EN.md`) are
  updated whenever the Russian version changes; cross-links between
  `README.md` and `README.EN.md` in the headers of both versions are
  mandatory.
