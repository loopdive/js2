---
id: 11080
title: "Octane: zlib and CodeLoad run, with QuickJS for their run-time texts"
status: done
sprint: current
completed: 2027-01-02
created: 2027-01-02
updated: 2027-01-02
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: benchmarks
goal: performance
related: [874, 10056, 10218]
---

# Octane: zlib and CodeLoad run, with QuickJS for their run-time texts

On the website both stop with "RuntimeError: unreachable" for WasmGC, linear memory and native. They call the global
`eval` through a variable, on texts made at run time. js2 runs such texts in QuickJS (#10218), which the package's
`compile()` links on demand. The benchmark compiles through the prepared entry, which never links it.

## Implementation Plan

- `withRunTimeCode` (`src/test262/runtime-eval.ts`): the part of `withRuntimeEval` that adds the library and the engine,
  now a function of its own. test262 and the benchmark share it.
- `benchmarks/octane/manifest.json`: a program that gives texts to `eval` names the globals that they read
  (`runTimeCodeGlobals`). `buildOptions` in `driver.mjs` decides everything from that one field. EarleyBoyer, Typescript
  and Mandreel contain an `eval` that no run reaches, so they keep their build without the engine.
- The driver of these programs is a module with sloppy code (#11028), and puts the named globals on the global object.
  As a Script with exports its functions are no properties of the global object, and a text could not find them.
- LLVM takes no module with two memories, so linear memory is js2's own code and wasm-opt there.
- One run of zlib takes 20 to 30 seconds. No sample and no cold round starts after a minute, and the limit for a
  measured run is 10 minutes. Every other program still gets all 5 samples and 9 rounds.

## Result

Both programs run on all three targets. CodeLoad checks its own results. The website shows their figures after the next
benchmark refresh. They are low, since QuickJS interprets the code. In a busy cloud container, Node 22, milliseconds per
run (2027-01-02):

| Program  | V8  | WasmGC | Linear memory | Native |
| -------- | --- | ------ | ------------- | ------ |
| CodeLoad | 2.9 | 16     | 15            | 17     |
| zlib     | 264 | 26,110 | 18,037        | 14,832 |

Test: `tests/issue-11080-octane-run-time-code.test.ts`.
