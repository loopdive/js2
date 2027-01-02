---
id: 11082
title: "Website: the size of every program beside its speed, with the engine that it needs"
status: done
sprint: current
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: feature
area: website
goal: npm-library-support
related: [11078, 11073, 9435, 11024]
---

# #11082: program sizes

## Problem

The project lead on 2027-01-02: "We also should show module size alongside the performance", and "Module size for v8 should
include runtime and module size as extended bars. Make a toggle to switch include runtime on and off which is on by
default". Only the Wasmtime section and the eval section had a size, as text, and V8 had none.

## Implementation Plan

What is counted:

- The program as it would be shipped: the WebAssembly module, the native executable, or for V8 the program as one minified
  module. Every generator already knew the first two (`binaryBytes`, `executableBytes`, `binarySize`, `bytes`); they are now
  published with the speeds. Acorn's native row had the size of its module and now has that of the executable.
- `scriptBytes` in `benchmarks/cold/script.mjs` is the one rule for JavaScript. It bundles the source graph of a program without
  the script wrapper that a cold run needs, and replaces the separate minifier of the Wasmtime series. Octane runs in
  sloppy mode, so its drivers are measured as CommonJS.
- The engine (`engineBytes` in `scripts/lib/measurement-environment.mjs`): the whole executable of Node.js, which contains V8,
  and of Wasmtime. `benchmark-manifest.json` keeps both beside the versions, once for the whole website.
- V8 runs the script and WebAssembly in Node.js. Wasmtime runs the builds that name it and those of the serverless section. A
  native executable needs no engine (`engineOf`).

Website:

- `speedsFrom` passes the sizes on as `bytes: { own, baseline }`, so every series has them in one shape.
- `benchmark-stacked-bar.js` is the part of the runtime bar (#11078) that does not depend on time: parts that add up, and lines
  for the baseline. `benchmark-runtime-bar.js` and `benchmark-size-bar.js` are its two users. They look like the speed bars, by
  the same `fill`, `mark` and `tint` (the project lead on 2027-01-02: "The bar chart style should be kept the same").
- `sizes` is a third `siteChoice` (`?size=program`), remembered on every page. Its buttons stand beside the charts, with the
  choice of the engine, and in the controls of the npm page.
- `chartsOf` makes the charts of every table, `whenChosen` hands each page the engines to count, so no page knows the switch.
- A table has the column only where a size is known. The Python page (compressed sizes of its own) and "optimizer on and
  off" have none.
- The line below a table names the engines, their versions and sizes.

Removed: the size as text in two sections, and the second results file of the Wasmtime section from the website. The regression
check still uses it.

## Acceptance criteria

- `tests/issue-11082-program-sizes.test.ts`: parts per build, without engines, the engine of a median, the column, the units,
  the choice.
- `tests/benchmark-module-size-generator.test.ts`: the size of a script has nothing of the bundler in it.

## Not counted

- The interpreter that the "Interpreter" lane of the Wasmtime section loads before its module, and js2 itself, which the host of
  a side module needs. The page says both. Neither size is in the results that the refresh carries forward.

## Result

Until the next benchmark and npm refresh the published files have sizes for the small programs and the eval programs only, and
no engine sizes. The bars then show the programs alone. `jsBytes` of `runtime-eval.json`, which is measured by hand, was
computed from its published sources; its times are unchanged.
