---
id: 8945
title: "Prepared path: a Script whose exports the host calls (Octane driver)"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
feasibility: easy
task_type: feature
area: ir, benchmarks
language_feature: scripts
goal: ir-full-coverage
sprint: current
parent: 7354
related: [874, 7905, 8824, 8875, 8876]
---

# A Script with exports

## Problem

The Octane benches are classic sloppy Scripts. The host can call a function of a Prepared program only through a typed
`export`, and TypeScript makes a Module of every source that writes one. The `ir` lane therefore compiled a mix: sloppy code
(`inferModuleStrictArguments: false`) in a source the parser and checker treat as a Module. Measured on main 0c651ef10c
with small programs:

| program | mix | Script |
|---|---|---|
| `this` in a called function | run-time abort | global object |
| a function declared twice | run-time abort | the last one |
| `var await`, `yield`, `static` as names | refused | names |

## Implementation Plan

The one signal is the parser's `externalModuleIndicator`: `ts.isExternalModule` answers from it everywhere, while the code
that publishes exports asks the `export` modifier. So a source parsed without the indicator is a Script whose exports work.

| Module | Change |
|---|---|
| `src/checker/parse-user-source.ts` | `asScript`: parse options under which an `export` makes no Module |
| `src/checker/index.ts` | `AnalyzeOptions.exportingScript` parses the entry with them |
| `src/ir/eval/literal-dynamic-code.ts` | the discovery of literal eval texts takes the parse options, to find the same sites |
| `src/test262/test262-prepared-entry.ts` | the option `exportingScript` |
| `benchmarks/octane/worker-js2.mjs` | the `ir` lane sets it; the driver text and the other lanes stay as they are |

A list of names to export was the alternative. It would need a second answer beside the `export` modifier at each of the
places that ask it (host-called functions, export intents, callable aliases, presentation).

Acceptance: the programs above answer as node; without the option nothing changes; the benches that ran still run.

## Result

`tests/issue-8945-exporting-script.test.ts`: 8 tests, against node. All 805 proving programs are byte-identical to main 0c651ef10c.

`benchmarks/octane/driver.mjs` compiled both ways on main 0c651ef10c: richards, splay and raytrace give the same bytes, deltablue
(-1.2 kB) and crypto (+0.7 kB) differ, and navier-stokes, refused before ("a direct call of checkResult installs no receiver
for its 'this'"), compiles. richards passes in the `ir` lane.

Still missing for the benches this was made for: `eval` as a value (`zlib` reads it at its top level, `code-load` in
`setupCodeLoad`, whose texts are made at run time) and `parseFloat` as a value (`code-load`).

2026-12-24, with #8875 and #8876 merged locally: `typescript` runs unmodified in the `ir` lane and passes its own check (parse
errors, checksum). Compile 365 s; best run 5.0 s of CPU time against 219 ms in V8. Three functions are compiled to an abort that
the bench does not reach.
