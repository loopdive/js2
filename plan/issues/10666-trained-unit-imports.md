---
id: 10666
title: Bound cross-unit LLVM imports by measured call weights
status: done
completed: 2026-12-31
sprint: current
created: 2026-12-31
updated: 2026-12-31
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: hard
task_type: performance
area: compiler
goal: npm-library-support
related: [10549, 10656, 10660]
---

## Problem

The LLVM build of the full TypeScript checker splits large programs into
units. The static import budget rejects a small helper with a cold nested
call if enough callers could inline it. The two busiest units accounted
for 901,997 of 1,058,207 direct fixed-field hits in the local 418 trace.

## Plan

Use optional weights from an earlier optimized build. Rank only calls
that still exist. Share the existing definition and declaration handling.
Bound extra LLVM text and eligible call sites. Give clang the same input
in the generation and use stages. Keep all original definitions, addresses,
memory reads, slow branches and traps. Leave quick units, data, ordinary
builds and below-budget modules unchanged.

## Verification

Exercise the actual budget splitter with and without weights. Check
mutations, missing profile pairs, declarations, oversized functions and
the host string limit. Compare selection on previous TypeScript inputs.

## Interface and limits

See [Collect and apply LLVM call weights](../../docs/native-call-weights.md)
for both build APIs, the macOS extraction command and the comparison procedure.

For each eligible unit the compiler offers at most four additional
current bodies of up to 1,200 characters each. A local wrapper may help
rank a helper. Only a measured direct pair can inline it. With 100 or
more candidate sites, at most 5% remain eligible, ranked by weight per
site. The static and measured paths share code to include transitive
declarations. The new path limits extra input to 512 KiB per unit and
the estimated sum of body text across eligible sites to 2 MiB. Those
limits concern LLVM input. Machine code size is measured separately.

## Results

The local 418 replay compared the archived definitions for two units
with the bounded import experiment. The extractor read 8,091 entries
from two hash-checked optimized Mach-O objects. Repeating an object
was rejected. Using the archived helper pool from unit 15, the compiler
selected the same four helpers in each unit. All 3,185 and 2,021 caller
definitions respectively and the eight import bodies matched byte for
byte. The replay checked selection and rewriting, not the complete build.

The budgeted native test trains and runs a split executable with writes
to a global and linear memory. All 18 tests across the new suite, the
training budget and native profiles passed. No new full TypeScript,
test262, Acorn or Octane numbers are claimed. Keep this opt-in until
paired complete builds justify enabling it by default.
