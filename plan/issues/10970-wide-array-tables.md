---
id: 10970
title: Defer dense array property tables alongside wide records
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: optimization
area: backend
goal: npm-library-support
related: [7983, 9448, 9683]
---

## Problem

The third full TypeScript 5.9.3 check and emit in the archived integrated
linear module creates 36,916 arrays. In that trace, 27,081 of their 16-byte
property tables had no observed payload read. That is an upper bound.
An ordinary access may still publish a table without reading its payload.
Short literal factories are separate. The compact record pass already
avoids an eager table for the general ArrayCreate factory.

## Implementation Plan

- Share the proof for deferred arrays in src/backend/wasmgc/program/record-table-reads.ts.
  Require a closed module, nullable table, unique final array subtype and
  complete inventory of table readers. Keep the wide record optimization
  even if arrays need eager tables.
- Reuse the existing array materializer. Keep the length descriptor live,
  including through mutations before publication. Cover reader copies.
- Compare observable behavior with Node on both targets and count actual
  table publications. Check a small native LLVM workload separately from
  full TypeScript performance.

## Result

On main b9bfd629fe78 the wide path now shares the compact path's
proof for deferred tables. Both check the mutable nullable property
slot on a root object and the absence of typed bypasses for the final
array subtype. The general materializer publishes the original pair.
The wide named writer reserves four slots for length plus another key.
It uses knownPropertyTable to place the existing length entry. A failed
assignment can still publish the table but cannot add its key. An
independent review found no blocking issue.

A synthetic loop creates 4,096 empty arrays and 4,096 dense arrays.
In 0, 512 or 4,096 turns both arrays get a named property twice.
In each case the warmed linear module saved 8,192 allocations and
131,072 bytes of allocation volume. The first prototype retried the
ordinary setter, the second created a two-slot table immediately
before growing it. The final variant removes both costs in this loop.

Under load the paired median warm LLVM times changed by -2.50%,
-12.54% and -9.73% respectively in 48 alternating pairs. Only the
middle case excluded parity at 95%. Executable size grew 64 bytes,
linear Wasm 282 bytes, WasmGC 239 bytes. The two final Wasm modules
matched the measured inputs byte for byte. No claim for build time,
retained memory or full TypeScript speed. Of 36,916 checker arrays,
7,569 used a separate short-literal factory outside this change.
