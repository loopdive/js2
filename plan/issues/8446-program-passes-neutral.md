---
id: 8446
title: "The program passes read and write neutral object operations"
status: in-progress
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: m
complexity: L
feasibility: medium
reasoning_effort: high
task_type: refactor
area: ir, backend
language_feature: compiler-internals
es_edition: multi
goal: ir-full-coverage
parent: 8379
depends_on: [8445]
related: [7354, 8417, 8427, 8456]
origin: "Step 9 of #8379: the optimizations of the whole program serve both backends"
---

# #8446 — The program passes read and write neutral object operations

## Problem

The passes in `src/backend/wasmgc/program/` make Acorn three times as fast on WasmGC. They read and write GC
instructions, so linear memory cannot run them. A throwaway experiment ran them for linear memory all the same, by way of
the GC form. Acorn parsing itself, thread CPU in ms, median of 13 blocks after 20 warm-ups, one run, 2026-12-22, load
about 80:

| Program | ms |
|---|---|
| WasmGC, all passes | 54.18 |
| linear, no pass (#8445) | 92.70 |
| linear, `internalGcCarriers` | 101.40 |
| linear, and `liftInvocationContext` | 88.84 |
| linear, and `outlineFailureArms` | 92.27 |
| linear, and `specializeNumberRegions` | 86.82 |
| linear, and `fusePropertyReads` (all passes) | 51.62 |

The gain is in the last one, and it needs the others before it. So they move together.

## Implementation Plan

This issue changes the notation only. WasmGC output stays byte-identical, and linear memory does not run the passes yet:
that is #8456.

- A Prepared program stays neutral in the ledger for WasmGC too. The compiler resolves it once, behind the passes, with
  the same `neutralToGc`. A Prepared program that runs no pass is resolved at the same place.
- The passes read and write `NeutralInstr`. `struct.get` with `typeIdx` and `fieldIdx` becomes `record.get` with `type`
  and `field`, and so on: one operation for one instruction, as in #8417.
- `scripts/neutralize-runtime.mjs` does it. It converts written instructions already; it learns comparisons
  (`op.op === "struct.get"`), `case` labels, `Extract<Instr, …>` and the property reads behind them. It asks the type
  checker which `typeIdx` belongs to a converted instruction, because `call_indirect`, value types and functions keep
  theirs. What it cannot convert it names.
- The tests that build GC modules by hand go through the same script.
- The files stay in `src/backend/wasmgc/program/`. Moving them would break every open PR on them; one rename follows when
  those have landed, together with `src/runtime/wasmgc/`.

### Coordination

PR 8393 and the PRs stacked on it change most of these files and add about fifty. The script makes the order of landing
irrelevant: whoever comes second takes their own side of a conflict and runs it. It is tried on that branch's files too,
in a scratch copy.

### Acceptance

- WasmGC byte-identical: 805 proving programs, Acorn, the emit corpus of the direct backends.
- The tests of the passes pass, and no pass names a GC instruction (checked by the same test that checks the runtime).
- Code quality: one place resolves a Prepared program for WasmGC; no pass has two notations; the script stays one file.
