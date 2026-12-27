---
id: 9974
title: "Show in `js2wasm explain` which code is slow to analyse"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
feasibility: medium
reasoning_effort: medium
task_type: feature
area: tooling
goal: performance
sprint: current
related: [9864, 9782, 9445]
---

# #9974 — What the analysis of a program costs, by its cause

## Problem

`js2wasm explain` (#9864) names the unknowns that slow a program down when it runs, and not what makes it slow to
compile. One helper of a bundler can take half of the work of the type analysis, or so much that the analysis gives up
(#9445) and the program silently goes without object layouts.

## Implementation Plan

Measured on 2026-12-27 on main f80c75057 with #9864, each file analysed as a program of its own, in this container:

| Program | Time | Largest cause |
| --- | --- | --- |
| Acorn | 1.8 s | spread thinly |
| Lodash | 5 s | spread thinly |
| esbuild `main.js` | 0.8 s | two getter helpers, 22 % |
| prettier 3.8.1 `yaml.js` | 3.4 s, stops at the limit | two getter helpers, 47 % |
| prettier 3.8.1 `markdown.js` | 3 s, stops at the limit | getters on a prototype, 48 % |
| prettier 3.8.1 `postcss.js` | 10.5 s, stops at the limit | one export helper, 86 % |

The places that pay for the work are many and small: the top expression has 1 to 2.5 %. So the work of a getter or a
setter counts for the code that defined it. All other work counts for the function whose code it is.

- `src/ir/analysis/object-flow/analysis-work.ts`: the counts. One evaluated expression counts as three followed calls,
  as measured. Without a report nothing is counted (before main took #9878: seven runs of the analysis over Acorn take 1.39 to 1.43 s at best
  before and 1.46 s after, within the spread of 0.3 s between runs).
- `src/compiler/analysis-costs.ts`: the shares by place. `src/ir/text/analysis-costs.ts`: their text.
- Shared: `source-places.ts` and `source-place.ts`, moved out of the unknowns, which use them too.

Shares are shown and no counts: the order of the analysis is no property of the program, and a later version can change
it. They repeat from run to run, unlike times.

## Acceptance criteria

- The report names the helper, and the share is gone where its fix is applied.
- Programs that take little work get no such part, and other compiles count nothing.
- One module each for counting, attributing and formatting; no second copy of the code that shows a place.

## Result

As planned, tests in `tests/issue-9974-analysis-costs.test.ts`. In `explain` of prettier's `yaml.mjs` the export helper has
36.6 % and a second getter helper 31.4 %, and the report tells that the compile gives up, which it does at the same limit.
The limit also counts types that no call follows, such as `string`; "Recompile only what changed" takes that and the
helper itself.
