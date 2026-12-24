---
id: 8914
title: "release: the JSR package is over its size budget, so the next publish would fail"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: release
goal: ci-hardening
---

# #8914 — JSR package over its size budget

`pnpm run build:jsr && pnpm run check:jsr-package-budget` on `93444e9a13`
(2026-12-24): 19,910,282 bytes against the budget of 18,874,368. The JSR job of
`publish-npm.yml` runs the same check, so the v0.72.0 tag would have published
to npm and failed on JSR.

Cause: Vite does not strip whitespace from an ES-format library build. The
"minified" bundle still had its indentation and comments.

## Implementation Plan

- `scripts/prepare-jsr-dist.mjs`: one esbuild pass over every `dist/**/*.js`
  with `minifyWhitespace` only. Names stay as the Vite build left them
  (`keepNames`). `listDeclarationFiles` becomes `listFiles(directory, extension)`
  and serves both the declarations and the JavaScript.
- Keep the budget as it is.

Acceptance: the budget check passes, and the compiler built this way gives the
same results as the npm build.

## Result

Test: `tests/issue-8914.test.ts`.

- 14,489,475 bytes, 4.4 MB below the budget. The largest file went from
  17,558,235 to 12,186,148 bytes.
- Compiled with the JSR build and run: eight programs (B-tree, expression
  evaluator, LZ77, n-body, ray tracer, three SHA-256 variants), with and without
  the optimizer. All 16 results equal Node's.
