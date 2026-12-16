---
id: 8062
title: "Standalone Date.now() should select the clock@1 embedder capability instead of returning 0"
status: ready
created: 2026-12-16
updated: 2026-12-16
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: compiler
language_feature: date
goal: architecture
sprint: current
parent: 8057
related: [8059, 2164, 4577]
---
# #8062 — Date.now() in standalone

Found by #8059 (main `8705b0ba`, 2026-12-16). On `target: "standalone"`,
`new Date()` selects clock@1 (`env::__date_now`, embedder provider), but
`Date.now()` lowers to the constant 0 (`emitStandaloneDateNowValue`, #2164).
The playground async example therefore prints "took ~0ms".

Also observed: rewriting `website/playground/examples/js/async.ts` to use
`new Date().getTime()`, or removing its four `Date.now()` lines, makes it fail
to compile ("generic Promise owner fetchUser … lost its source proof/ABI
closure after issuance"), so the timer/promise admission depends on the exact
source.

## Implementation Plan

To be written by the owner: lower `Date.now()` through the same clock@1
requirement as `new Date()` when the embedder provider is selected; keep 0
only where no clock exists. Acceptance: the unchanged async example prints a
non-zero sequential time in the playground embedder.
