---
id: 7734
title: "Preserve abrupt completion across finally on the IR path"
status: done
completed: 2026-12-03
created: 2026-12-03
assignee: ttraenkler/codex
priority: high
goal: core-semantics
related: [5165]
---

# Preserve abrupt completion across finally

## Implementation Plan

Keep the existing IR return and loop-branch instructions. In the Wasm
lowerer, route a pending return or loop branch out of its protected try
before running finally. The cleanup boundary owns the evaluated return
value so a canceled nested exit cannot overwrite it. Normal completion and
a pending exit share the cleanup body. Run exceptional cleanup through the
existing catch handlers and keep the iterator and generator barriers.

Keep completion dispatch in the abrupt-exit lowering module and reuse the
existing nested-buffer emitter. Compare the four original ES5 cases in both
modes against the same main source and verify old and new cleanup cases
against Node.


## Verification

Regression tests: `tests/ir-finally-abrupt-exit.test.ts` and
`tests/issue-5165-tail-control-flow.test.ts`.

The exact main/candidate comparison covered 42 original Test262 ES5 files
with both legal modes and the original harness. Passing variants rose from
64/84 to 72/84. All eight gains were in the four original files that reached
the early-return barrier and no prior pass was lost. All passing modules had
zero Wasm imports. Fifteen additional Node comparisons covered nested
completion, overridden branches, exception ownership and re-entry.

The adjacent suites passed 155/158 cases. The three remaining tests also
failed on the unchanged baseline and exercise the legacy and foreign-host
exception boundary. The adversarial review verified per-boundary payloads,
branch depths and exceptional cleanup ordering for admitted IR. The legacy
foreign-exception behavior of the Wasm EH emitter is unchanged.
