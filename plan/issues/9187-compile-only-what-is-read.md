---
id: 9187
title: "Prepared path: no work whose result nothing reads, and cheaper walks over the module"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir, backend
goal: ir-full-coverage
parent: 8538
related: [7380, 8538, 8539, 9067, 9174]
---

# No work whose result nothing reads

A child of [8538](8538-prepared-compile-time.md), its rows 2, 3 and 6.

## Problem

Measured 2026-12-25 on main `ea2e96f2b`, Node 24.24.0, 4 cores, self-checks off, without `wasm-opt`:

- **Acorn as a single file: 62 s.** 26 s of it is `handedTo` (`object-flow/provenance.ts`). It walks everything that the
  arguments of a call of unknown code hold, for each such call and round. Only the audit of #9067 reads the result:
  `giveAway` drops it in a compile.
- **Acorn plus a small typed driver: 39.3 s**, a flat profile. Several parts of it are of no use to a production compile:
  - the ledger of the module keeps a deep snapshot of every body, type and initializer, which only its layout audit
    reads, and that runs only with `JS2WASM_VALIDATE_PREPARED=1`;
  - `verifyIrFunction` runs between the IR passes, although the finished functions are verified in any case;
  - the realm plan is compared with itself on every question.
- `generalCategorySpans` scans all code points once for each of the 30 categories (0.5 s).
- `Object.create(null)` proves for every function that nothing escapes, before it looks whether the file has such a call.

## Implementation Plan

Each change stays in the module that owns the work. No cache is added.

| Module | Change |
| --- | --- |
| `object-flow/outside.ts`, `program-flow.ts` | `passTo` collects what a call hands over only for an audit |
| `wasm/physical/module-reservations.ts` | one `#audited`, read once: a ledger without an audit takes no snapshots |
| `prepared-program/program-middleend-ir.ts` | states between the passes are verified behind the switch, the finished ones always |
| `program/native-realm.ts` | the same for the parts that the realm reserved itself; the owner, the requirements and the input are checked always |
| `regexp-unicode-ranges.ts` | one pass with one alternative per category |
| `prepare-object-create.ts`, `regexp-literal-support.ts` | look for the operation first, then prove or index |
| `native-primitive-boundary-abi.ts` | the demands indexed once by operation in place of a `filter` for each |
| `instruction-walk.ts`, `receiver-helper-sites.ts` | the frame on top is kept in variables, not on the stack; `Set` for a walk that ends with the call |
| `local-reference-facts.ts` | a state that the caller gives up is changed in place, not copied |

Acceptance: equal module bytes on the proving programs, with the self-checks on and off; no new helper beside
an existing one.

## Result

2026-12-25, the same machine. Base and head ran at the same time, one run each.

| Program | Base | Head | Module |
| --- | --: | --: | --- |
| Acorn as a single file, WasmGC | 62.2 s | 34.4 s | 1,309,965 bytes, equal |
| Acorn plus driver, WasmGC | 41.7 s | 38.2 s | 1,738,671 bytes, equal |

The 805 proving programs (`scripts/prepared-byte-identity.mts`) give the same bytes as main `28c6ba0ef`, with
`JS2WASM_VALIDATE_PREPARED` unset and with 1.

`tests/issue-9187-compile-only-what-is-read.test.ts`: the audit data and the snapshots exist only where something reads
them, and the category table is the one that a test of every code point gives.
