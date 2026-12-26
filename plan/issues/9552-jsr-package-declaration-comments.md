---
id: 9552
title: "The JSR package is over its size limit"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: easy
reasoning_effort: low
task_type: infrastructure
area: release
goal: standalone-mode
---

# #9552 — The JSR package is over its size limit

## Problem

`pnpm run build:jsr && pnpm run check:jsr-package-budget` on main 552b9ba5a3 (2026-12-25): 19,657,585 of 18,874,368
bytes. The publish workflow would stop at this step. On 2026-12-24 the package had 16.08 MB. The registry refuses
more than 20 MiB.

## Implementation Plan

- 2,532,617 bytes are declaration files, 441 of them, and more than half of that is comments of files that no user
  opens: only `index`, `runtime` and `optimize` are public.
- `scripts/prepare-jsr-dist.mjs` removes the comments of the other files, by `withoutComments` in
  `scripts/lib/declaration-comments.mjs`, which prints the file with TypeScript's printer.
- A file with `/// <reference>` lines stays as it is.
- The limit stays. esbuild's syntax minifier was measured too: it saves 0.05 MB, so it stays off.

## Result

18,306,598 bytes. A program that imports all three entries gets the same types and the same type error from both builds
(TypeScript 5, `skipLibCheck: false`). Test: `tests/issue-9552-jsr-declaration-comments.test.ts`.
