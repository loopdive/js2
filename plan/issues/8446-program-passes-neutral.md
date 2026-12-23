---
id: 8446
title: "The program passes read and write neutral object operations"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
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
related: [7354, 8417, 8427, 8456, 8475, 8476]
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

- WasmGC byte-identical: 805 proving programs, the emit corpus of the direct backends, and Acorn except for writes of
  `null` (see the result).
- The tests of the passes pass, and no pass names a GC instruction (checked by the same test that checks the runtime).
- Code quality: one place resolves a Prepared program for WasmGC; no pass has two notations; the script stays one file.

## Result (2026-12-22)

A Prepared program stays neutral up to `lowerPreparedProgram` in `src/compiler/prepared-lowering.ts`, the one place that resolves it,
behind the passes. The passes read and write neutral operations; 38 files changed.

**Checks**

- 805 proving programs, 45 emits of the direct backends and 40 string rows: WasmGC byte-identical.
- Acorn on both backends: 23/23 files and 2/2 API cases.
- Acorn's WasmGC module differs from the reference by 44 bytes, for one reason. `o.x = null` was a separate GC
  instruction (`ref.null.eq`) that `receiver-writes.ts` did not know, so the write took the slow path. It is now
  `object.null` like any other null, and takes the fast one. With null excluded again, the module is byte-identical.
- The 49 test files that reach an emitted Prepared module: none fails that passes on main.
- `tests/issue-7984-receiver-paths.test.ts` may take 300 s instead of 180 s: on a loaded machine its long test took 208 s
  before this change and 228 s after it.

**Other branches.** Merging the tip of the stack on PR 8393 (`5cd51cfce4`) conflicts in 49 source files. After
`scripts/neutralize-runtime.mjs --merge`, 12 of them keep one to three conflicts, and three that were never converted
keep theirs. The recipe is in `docs/architecture/neutral-object-operations.md`.

**Review.** One adversarial review with fresh context. It found no wrong output of the compiler. All fixed here:

- 149 tests in 14 files, and one helper that a script uses, wrote a binary from an emission without resolving it. They
  go through `tests/helpers/gc-module.ts` now.
- The checks of the physical module did not know neutral operations. Now one walk checks every index of both forms,
  function values included; the second walk only refuses instructions of one backend. The validator's tests seed neutral
  operations.
- `--merge` converted conflicts in files that keep their GC instructions, and passed over conflicts without three sides
  in silence. It takes a conflict only if one side is already converted, names the others, and restores the files when
  it stops midway.
- The arm for `try_table` in `number-regions.ts` had lost its purpose with `try`, which nested its handlers.
- Stray blank lines between imports, and a test that no longer covered a protected body.

Left alone: `tests/helpers/physical-completion-source-parity.mjs` and the emission in
`tests/helpers/semantic-provider-source-receipts.mjs`. They compare checkouts of past commits for finished work, one is
pinned by its hash, and no test reaches that part.

Two findings are older than this change and would conflict with the open PRs on these files, so they are issues of their
own: the ledger's GC form, which only tests use (#8475), and helpers repeated across passes (#8476).
