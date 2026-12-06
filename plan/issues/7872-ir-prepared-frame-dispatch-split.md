---
id: 7872
title: "Split the kind-neutral frame dispatch out of the prepared async frame engine"
status: ready
sprint: current
created: 2026-12-06
updated: 2026-12-06
priority: high
feasibility: hard
reasoning_effort: high
task_type: feature
area: ir
language_feature: generators
goal: ir-full-coverage
assignee: "ttraenkler/L7704"
parent: 7848
related: [7850, 7873, 3527]
---

# Split the kind-neutral frame dispatch out of the prepared async frame engine

Child B2b of [#7848](./7848-ir-standalone-native-generators.md). The #7850 split, lead decision 2026-12-06. It
lands before B2c (#7873), which adds the generator engine on top.

## Scope

`emitPreparedFrame` (`runtime/wasmgc/async/prepared-async-frame-engine.ts`, about 260 lines) mixes the state
machine every resumable frame needs with the Promise edges only async needs. This issue moves the kind-neutral part,
verbatim, to `runtime/wasmgc/frame/prepared-frame-dispatch.ts`:
- the locals, `operation()`, and `hydrate`/`spill`;
- the body, `goto` and `branch` state arms;
- the dispatch loop and the `try_table` shell.

It is parameterised by a state cell (read and write) and a per-kind `edges` object: suspend, resolve, reject,
rejected-resume, entry. The async engine passes its frame field and its current Promise edges.

## Acceptance

- `check:prepared-bytes` identical; gc `byte-diff-corpus --corpus sample` identical; acorn M1/M2 unchanged.
- The existing native frame kernel tests (`tests/issue-3527-native-frame-*.test.ts`) keep their results.
- Code quality: no behaviour change, no new parameter without a second user planned in #7873, and both functions under
  the function budget without a grant.

The implementation plan is detailed in the PR before code; this file carries the scope.
