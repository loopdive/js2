---
id: 9465
title: "Prepared path: resource packs are proved once, and a sealed module's bodies are not walked twice"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir, backend
goal: ir-full-coverage
parent: 8538
related: [7380, 8538, 8657, 9210]
---

# Resource packs proved once

A child of [8538](8538-prepared-compile-time.md), its row 2. It follows [9210](9210-facts-once-per-file.md).

## Problem

Measured 2026-12-25 on main `d93a200e20`, Node 25, 4 cores, self-checks off, a warm process:

- Every use of a native resource pack (objects, invocation, wrappers, BigInt, errors) declares its plan again and
  compares it with the one it was reserved from. Only another module of the compiler can make them differ.
- `seal()` walks all bodies again, to find function values that nothing declares. Each fill has walked them already.
- Each runtime manifest copies the standard provider catalogue and compares it with itself, four times per compile.
- The number formatter's declarations are rebuilt for every slot of the setups, its power tables twice per compile.

## Implementation Plan

| Module | Change |
| --- | --- |
| `src/backend/wasmgc/resources/native-*.ts` (15 files) | who owns the pack, and with which dependencies, is always checked; the plan and the bodies are compared again with `JS2WASM_VALIDATE_PREPARED=1` |
| `src/wasm/physical/module-reservations.ts`, `validate-module.ts` | a fill keeps the functions its body names as values; `seal()` compares them with the declared ones. A body that is changed after its fill is found by the layout audit, with the switch on |
| `src/ir/runtime/manifest.ts` | the catalogue is copied once per process; only a provider from elsewhere is compared with it |
| `src/ir/program/formatter-support.ts` | the last answer is kept: a frozen function of the source id |
| `src/runtime/wasmgc/values/number-ryu-tables.ts` | the power tables are constants, computed once |

Left to the owner of 9451: copies and freezing in `src/ir/program/data.ts` and `prepareTypedIrProgram`.

## Results

Best of 15 compiles in one process, two runs each, base and head by turns:

| Program | Base ms | Head ms |
| --- | ---: | ---: |
| a typical test262 test with its harness (139,852 bytes) | 916, 909 | 832, 797 |
| `console.log` of one line (65,374 bytes) | 294, 288 | 223, 225 |

The module bytes are equal on all 805 programs of `scripts/prepared-byte-identity.mts`.

`tests/issue-9465-resource-packs-proved-once.test.ts` shows what is still refused, with the switch on and off.
