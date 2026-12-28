---
id: 10294
title: "Run the Node port unit tests on macOS and Linux"
status: done
assignee: ttraenkler/codex-node-unit-tests
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: high
horizon: m
feasibility: high
task_type: bugfix
area: ir
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [8549, 8987, 9227, 9405, 9576, 10012, 10064]
# 2026-12-28. Four generated lines for Node’s glob module and bundled matcher.
# The build script emits one table of sources and bindings for the loader.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# Node port unit tests

## Implementation Plan

- Use the dispatcher analysis from #10149 for calls from realm built-ins.
  Check the object layout before
  reading brand flags in `buildHasBrandDefinition`.
- In `prepareForIr`, exclude the Node library source replaced by the command
  image when looking for dynamic code. Keep checking user files.
- Load Node's own minimatch bundle through the existing lazy module tables
  for `path.matchesGlob`. Verify that a join-only program omits it.
- Reuse the library builder for generated binding comparisons and the test
  runner's RPC helper before long builds. Assert Linux target semantics on
  other hosts. Exercise the late TCP write with the complete reply.
- Accept when all 36 Node port suites pass together without skipping tests,
  and the pinned path tests run through the standalone IR runner.

## Verification

Before the main update, the 36 suites passed all 683 tests with Node 26 on macOS. In the additional
Node 24.24.0 sample, 15 of 16 upstream path files passed. The other file
skips itself outside Windows, which the runner records as a failure.

The main update included #10149. Its position check preserves the generated
dispatcher and leaves ordinary same-named declarations alone. The extra
name check was removed after running the negative case.

## Regression tests

- `tests/issue-8987-internal-slots-for-node-library.test.ts` passes plain
  structs and branded objects through the same callback.
- `tests/issue-9227-node-path-import.test.ts` runs the matcher and checks
  that a join-only program leaves it out.
- `tests/issue-10012-wasi-commands-on-node-library.test.ts` verifies that
  commands with process access use the compiled library without warnings.
- `tests/issue-9576-node-net-http-wasi.test.ts` compares the complete replies
  and connection endings from the TCP and HTTP servers.
