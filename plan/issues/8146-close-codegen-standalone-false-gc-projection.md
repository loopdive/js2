---
id: 8146
title: "Codegen option standalone: false no longer projects to the gc target (slice 4a of #8057)"
status: done
created: 2026-12-18
updated: 2026-12-18
completed: 2026-12-18
assignee: ttraenkler/claude-s4a
priority: high
horizon: s
feasibility: easy
task_type: refactor
area: compiler, tests
language_feature: compiler-internals
goal: architecture
sprint: current
parent: 8057
depends_on: [8110]
related: [8089]
---

# #8146 — `standalone: false` is a compile error, not the gc target

Slice 4a of [#8057](./8057-remove-js-host-mode-from-main.md). After #8110,
`target: "gc"` throws, but `resolveCompileTargetProfile` still turned the
codegen projection `{ standalone: false }` (no `wasi`, no `target`) into the
gc profile. Internal callers (tests calling `generateModule` or
`createCodegenContext` directly) could therefore still build a JS-host
profile, so no host-only code was provably dead.

## Implementation Plan

- `src/target-profile.ts`, `resolveCompileTargetProfile`: after the target is
  resolved, a `gc` result throws `jsHostModeRemovedError("Codegen option
  standalone: false")`. Linear passes `target: "linear"` and is unaffected.
- The profile can no longer be the JavaScript environment, so the dead
  `environment: "javascript"` projection and the `hostValueInterop:
  "required"` arms fold away: `hostBridge: "always"` gives `"enabled"`,
  anything else `"off"` (unchanged for standalone, wasi and linear).
- Tests: `issue-1058-interface-callback-coercion` (an `it.fails` row) builds
  standalone; `issue-4177-lattice-plus-provability` drops its "host mode" row
  (already red on main since #8200 made the default standalone; the
  standalone string-concat row covers the same lattice fact).
- Code quality: one guard next to the existing `target: "gc"` guard; no new
  helper.

Later slices (B–G) delete the now-dead consumers; the inventory is in the
#8057 thread.

## Result

- `tests/issue-4396-target-profile.test.ts`, `issue-8110-reject-gc-target`,
  `issue-3525-source-map-safe-passes`, `issue-1058-interface-callback-coercion`,
  `issue-4177-lattice-plus-provability`: 64/64 pass (Node 25).
- Linear smoke and 27 linear test files: one failure
  (`issue-3497-linear-jsdoc-landing-signatures`, explicit-any row), which
  fails identically with main's `target-profile.ts`.
- Already red on main and untouched here: `issue-6715` and two `issue-4617`
  rows (`addHostStringConstantGlobal` always answers `undefined` since S7-c),
  two `issue-7136` rows (fixture uses environment `"standalone"`).
