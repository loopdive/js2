---
id: 10421
title: Bound repeated compiler work in large standalone package graphs
status: done
sprint: current
created: 2026-12-28
updated: 2026-12-29
completed: 2026-12-29
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
goal: npm-library-support
---

## Problem

On 28 December 2026 the full jsdom package graph still exceeded its 900 s
compile budget. Live V8 samples on main `6babacd8` with the loader, page
selection and unknown-key changes identified two repeated searches. During
source preparation the compiler checks every terminal unit against every
function emitted so far. A single lowering can also emit nested functions.
The ABI builder looks up each callable alias by searching all earlier
entries, including earlier aliases. It repeats this work on different
versions of the program.

## Implementation Plan

- In `src/ir/prepared-program/appended.ts`, index the prefix already
  examined for each growing list. Keep the first match, visit each element
  at most once and allow additions after a miss.
- In `program-source.ts` use that index just in the lowering loop. Remember
  every emitted ID, including lifted functions. Leave the order of emitted
  functions, diagnostic ownership and source maps unchanged.
- In `program-abi-contracts.ts` reuse the same index while declaring
  aliases. Preserve rejection of missing, forward and non-callable targets.
  Leave the separate live draft lookup unchanged because its callers can
  remove and reorder entries.
- Check cost by counting visited records and measuring the original and
  changed IR steps on identical inputs. Cover nested functions, alias order,
  duplicate identities and invalid references. Check the original package
  workload and emitted bytes as well as compiler tests. Keep benchmark
  results separate from the observed cost of just these searches.

## Results on 29 December 2026

Both phases now share one lazy index over their append-only lists. A binding
keeps its first declaration. The index resumes at the first unread row, so
a failed search can succeed after a later append. The source map collector
also emits matched records directly in derived-unit order.

The experiment alternated `6babacd80e97` and the patched implementations in
one Node 25.9.0 process. It warmed both up and verified matching entries and
captured inputs. Each timed interval began after a forced GC.

- In eight pairs with 4,096 chained aliases the median ABI time fell from
  257.0 to 24.8 ms. All eight pairs improved.
- In six pairs with 2,600 exported functions the median source preparation
  time fell from 1,936.7 to 1,851.5 ms. Five pairs improved. Thread CPU time
  improved in all six pairs, with a median paired reduction of 5.3%.
- All 61 tests in eight focused suites passed, including missing targets,
  aliases to globals, nested functions and a linear bound on visited rows.
  The TypeScript check passed. The two builds produced identical standalone
  bytes and answers for 128 import aliases, lifted functions and startup.
  The dynamic magic-string benchmark passed on each. Its raw module
  (577,951 bytes) and O4 module (403,219 bytes) were byte-identical across
  revisions. Single builds under load took 20.4 and 23.7 seconds respectively.

These timings isolate compiler work. The original jsdom trace had 46,212 of
135,860 ticks in GC. The two searches account for only part of its compile
cost. Completion of jsdom within 900 seconds remains unverified.
