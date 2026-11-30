---
id: 7655
title: "Shared per-program helper units from the dynamic-value legalization (ToNumber / ToPrimitive / toString(radix))"
status: backlog
sprint: Backlog
created: 2026-11-28
updated: 2026-11-28
priority: low
horizon: m
feasibility: hard
reasoning_effort: high
task_type: implementation
area: ir
goal: backend-agnostic-ir
depends_on: []
related: [7350]
---

# #7655 — shared per-program helper units from the legalization

## Problem

The dynamic-value legalization (`src/ir/program/dynamic-value-legalization.ts`) writes every conversion inline at its
use site. For a value that may be an object or a function, the program's ToNumber and ToPrimitive expand into a kind
chain with OrdinaryToPrimitive's method calls. Measured for #7350 B3e (2026-11-28, main `330caff2a8`,
`.tmp/b3e-snip.mts` with stub variants):

- ToNumber of one radix argument costs about **840 B per site**;
- an inline `Number.prototype.toString(radix)` arm costs +912 B at 1 site and +7,578 B at 8 sites.

The legalization maps functions 1:1 (`legalizeDynamicGlobals`), and the unit inventory (`program-source.ts`, derived
units) has no way to add a helper unit from the legalization. So B3e makes a non-constant radix a named run-time abort
(`Number.prototype.toString with a non-constant radix`). That costs no measured row: all 40 carrier rows use a
constant radix.

## Direction (to plan)

- One mechanism for legalization-derived helper units: a derived unit id, inventory and ABI rows, and validation.
  Each helper is emitted once per program, and each use site calls it.
- First users, in order of measured size:
  - a shared ToNumber, then ToPrimitive, of a carrier that may hold an object or a function;
  - B3e's `(x: f64, radix: carrier) -> string`.

## Yield census plan (before any code)

The census is run on current main, with its date and head, on the carriers, o411 and l420 lists. It counts the
following:

1. **Per-site conversion bytes.** For every compiled row, count the inline ToNumber / ToPrimitive / ToString chains
   that may reach an object or a function arm (sites with an object-or-function kind). Multiply by the measured
   ~840 B. Report rows where a shared helper would cross back under a size gate, and the total bytes saved.
2. **First stops.** Count rows whose first stop is `Number.prototype.toString with a non-constant radix`, and any
   other abort or refusal that names a missing shared helper.
3. **Other users.** Find other inline expansions with a per-site cost above 500 B (an OrdinaryToPrimitive call pair,
   the `+` operator's ToPrimitive, `dyn.to_string`'s object arm). Count them, and estimate a shared helper's saving
   for each.

The issue is planned only if (1) to (3) show a yield in rows, or a size-gate relief that unblocks a measured slice.

## Acceptance criteria (draft)

- The helper mechanism has at least two users in the same PR.
- Byte identity where no helper is emitted: `scripts/prepared-byte-identity.mts` 804 / 804.
- The census shows the measured saving and no lost rows.
