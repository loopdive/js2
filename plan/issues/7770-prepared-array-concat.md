---
id: 7770
title: "Implement generic Array.prototype.concat on the required Prepared Standalone path"
status: done
completed: 2026-12-03
sprint: current
created: 2026-12-03
updated: 2026-12-03
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
language_feature: arrays
goal: standalone-gap
parent: 7352
related: [4679, 1359]
---

# Array.prototype.concat in the Prepared realm

Eight ES5 files in the frozen Session B run reach the realm caller for a genuine `Array.prototype.concat` and abort. They exercise variadic and borrowed calls, ordinary array-like receivers, holes and inherited indices. An exact-manifest, original-harness replay on upstream `d1a2714297e8` reproduced all eight failures. The previous array concatenation work covered direct code generation.

## Implementation Plan

Implement the algorithm in `src/ir/program/dynamic-array-concat.ts` and register it in the existing Prepared prototype dispatcher and native realm catalog. Share the array brand check with `Array.isArray` and reuse the closure argument-vector protocol for detached calls. Compare all official files in the concat directory across editions, checking the same original sources and harness with a verified standalone IR execution for every newly passing file. Check observable order, errors and ordinary array construction against Node.

## Implementation

The Prepared method dispatches by the identity of the callee. It boxes the receiver, reads an array receiver's constructor before copying elements, and creates a fresh realm array. It checks the array brand for each item, snapshots its length and visits present indices with HasProperty, Get and CreateDataProperty. A final length write preserves trailing holes. Borrowed calls read every supplied argument from the closure argument vector.

In the closed symbol-free realm, the intrinsic Array species selects Array. An object or function constructor without a species selects Array too. An invalid primitive constructor throws the realm TypeError. The new concat algorithm is omitted for realms that name Symbol, preserving the existing behavior for a read of the builtin and leaving those call paths outside this change. User-defined species and explicit spreadability remain outside the supported realm.

## Verification

On December 3, 2026, the complete official concat directory on Test262 `b363f29d3c43` improved from 4/69 at upstream `d1a2714297e8` to 17/69. All 13 former runtime failures now pass. All 52 compile errors persist. Both receipts recorded every registered callback as settled. Each newly passing file ran on the verified standalone WasmGC IR path with a single compiler attempt and no legacy fallback.

The 9,029-file frozen ES5-and-earlier manifest contains nine of those 69 files. Eight now pass, up from zero. The ninth, `S15.4.4.4_A1_T4.js`, remains a frontend refusal for an unconverted dynamic value in an array literal. The five other gains are outside that edition manifest.

Five differential tests cover accessors that delete future elements, inherited destination setters, boxed receivers, borrowed calls, constructor exceptions and ordinary constructor objects without species. A separate typed concat control retained byte-identical Wasm and WAT on the ordinary JS-host and standalone paths.

## Tests

`tests/prepared-array-concat.test.ts` holds the five differential tests named above; each runs the same program in Node and on the Prepared standalone path and requires the same result.
