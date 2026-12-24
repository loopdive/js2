---
id: 9094
title: "A package that reads /usr/bin/ldd compiles it as a CommonJS module"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
feasibility: easy
reasoning_effort: low
task_type: bug
area: resolver
language_feature: commonjs
goal: npm-library-support
related: [8815, 9063]
---

# #9094 — `/usr/bin/ldd` as a module of jest

## Problem

A file that passes `require` on, or calls it with a computed name, may load any name that one of its calls holds
(#8815), so the graph holds each of them that names a file. unrs-resolver calls `readFileSync("/usr/bin/ldd", "utf-8")`
next to a computed `require`: the shell script became a "module" of jest. Its text parses to something that is no ES
module, and the first class of the program is then refused as a Script's (measured with jest, 2026-12-24).

## Implementation Plan

- `src/cjs-wrapper-names.ts`: `passedSpecifiers` leaves out absolute names without the extension of a module.
  A direct `require("/abs")` still
  loads its file. A call that does pass such a name to `require` meets the abort of a computed name, as for any name the
  graph never saw.
- The rewrite writes `import("js2-unsupported:…")` where a CommonJS file needs what no loader provides (a computed
  `require`, `require.resolve`, `module.parent`, `__dirname`), because no path lowered `import()`. Since #8894 one does:
  the program went on with a promise, a silent wrong answer (five rows of the #8815 test fail on main for it).
  `src/shared/contracts/unsupported-call.ts` holds the text and its test. `isImportCall` leaves such a call out and the
  lowering refuses it with what it stands for, so the function that holds it is again one the build cannot compile.

Quality: one condition at the place that collects the names; the rewrite and the lowering share one contract.

Acceptance: the row in `tests/issue-8815-cjs-loader-graph.test.ts`; jest gets past its first class; the five rows pass.

## Result

As planned.
