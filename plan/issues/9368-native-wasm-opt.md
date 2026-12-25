---
id: 9368
title: "The final optimizer runs as Binaryen's native build on all cores instead of its JavaScript build on one"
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
area: tooling
goal: ir-full-coverage
parent: 8538
related: [1580, 6478, 6742]
---

# Native wasm-opt

A child of [8538](8538-prepared-compile-time.md).

## Problem

The command line optimizes with `wasm-opt -O3` by default. js2 takes the `wasm-opt` on PATH, else the one of the
`binaryen` package, and that is Binaryen compiled to JavaScript: it runs on one core. For Acorn it takes 35 to 40 s, as
long as js2 itself. Users who install `binaryen` globally, as the README says, get that build on PATH.

## Decision

Project lead, 2026-12-25: use the npm package `wasm-opt`, which ships Binaryen 132 as a native program per platform. js2
depends on its platform packages `@wasm-opt/<platform>-<arch>` directly and not on the wrapper. The wrapper adds a
command named `wasm-opt`, which collides with binaryen's, and the package `tar`. js2 needs neither.

The version is pinned exactly: the packages have one outside maintainer, and the lockfile holds their hashes. They have
no install scripts.

## Implementation Plan

| Module | Change |
| --- | --- |
| `package.json` | `optionalDependencies` on the five platform packages |
| `src/wasm-opt-path.ts` (new) | which executable runs; taken out of `optimize.ts`, plus the native build; it reads PATH itself, so it needs no `which` command |
| `src/optimize.ts` | asks it; its two copies of the Node loader and the unused `getNodeImports` go, `getSyncNodeLoader` of `src/env.ts` replaces them |

Order: a `wasm-opt` the user put on PATH, the native build, one that an npm package put on PATH, the `binaryen` package.
A program lies on PATH because of an npm package when its real path goes through `node_modules`.

Acceptance: the bytes stay the same as with binaryen 132's JavaScript build; without the native build everything works as
before; the lookup exists once.

## Result

Measured on 2026-12-25 on main `f57984a024`, 4 cores, Node 24, with the flags js2 passes:

| Program | JavaScript build | Native |
| --- | --- | --- |
| Acorn, `-O3` (1.75 MB) | 40.3 s | 3.7 s |
| Acorn, `-O4` | 40.8 s | 4.6 s |
| Acorn, `--prefer compact` | 38.3 s | 4.0 s |
| Program that prints an object, `-O3` (525 KB) | 12.2 s | 3.2 s |
| 47 of the 805 proving programs (every 17th), together | 20.0 s | 2.0 s |

All 53 results are the same bytes, with the same warnings. Highest memory for Acorn: 257 MB with the JavaScript build, 120 MB with the native one.

Limits:

- The packages ask for Node 24.14 or newer. On older versions npm and pnpm leave them out, so js2 takes `binaryen` there as
  before (tried with Node 22.24.0). The compiled program itself does not need Node.
- There is no package for macOS on Intel processors.
- When `binaryen` moves to a new version, these packages must move with it. The test compares the two versions.
- A global pnpm puts a script on PATH that does not lie in `node_modules`. It counts as the user's own.
- `scripts/lib/npm-compat-opt-budget.mjs` still plans with the JavaScript build's cost per megabyte (25 s at `-O4`, native
  about 2.6 s). It only skips levels that would now fit. New limits need a run of those lanes and are left out here.

## Review

A reviewer with fresh context found no wrong output. Fixed after it: a user's `wasm-opt` behind `node_modules/.bin` on PATH
was missed; install advice that led to the slow build; three outdated comments; a second copy of the Node loader.

Test: `tests/issue-9368-native-wasm-opt.test.ts`.
