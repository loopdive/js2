---
id: 10182
title: "`eval`, `Function` and `with` count for the object flow only where they run"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [8839, 9045, 9943, 10165]
---

# #10182 — `eval`, `Function` and `with` count for the object flow only where they run

## Problem

```js
function sc_jsNew(c) {
  var evalStr = "new c(";
  …
  return eval(evalStr);
}
```

One such function made the object flow take every name of the file for one that unknown code can read and change. In
Octane's EarleyBoyer, nothing calls it.

## Implementation Plan

- `object-flow/dynamic-code.ts` (new): what a file has of such code, which `source-index.ts` asked for in two places before,
  and the functions that all of it stands in.
- `knownTypesWhile` first runs the analysis without the dynamic code. Such a run is right if none of these functions is
  ever reached: before the first of them runs, only code has run that the analysis has seen. As soon as one is reached,
  the run ends, and another counts the code as before.
- Where such code runs with a file, there is one run, as before.

- Two analyses can take twice as long as one. Each has its own limits, and the caller's judgement starts anew.

Not covered:

- An indirect `eval`. The compiler puts `const … = eval` at the top of the file for it, before the analysis.
- The other parts of the compiler that ask for dynamic code, such as the homes of a script's variables. They still count
  code that never runs.

## Result (2026-12-27, on the branch of #10165)

The analysis of the unchanged EarleyBoyer ends after 1.7 s. One reason is left why its pairs get no layout: code reads
vectors that hold them by index.

Acceptance:

1. `tests/issue-10182-dynamic-code-that-never-runs.test.ts`: eight programs in which such code never runs and the objects
   keep their layouts, six in which it runs, all with Node's answers. The analysis itself says for each whether other code
   can store in a variable of the program. And ten programs whose calls Node confirms.
2. The speed guard's programs keep their speed.
