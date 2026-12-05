---
id: 7808
title: "Prepared RegExp construction from an existing matcher"
status: in-review
created: 2026-12-05
updated: 2026-12-05
priority: high
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
depends_on: [7699]
related: [7698, 7715, 7791]
---

# Prepared RegExp construction from an existing matcher

The standalone compiler must implement the function and constructor forms of
ECMAScript §22.2.4.1. A function call with undefined flags reads the live
constructor of a RegExp-like pattern and returns that pattern if the
constructor is the active intrinsic. Construction always allocates a fresh
wrapper with its own lastIndex. A branded pattern supplies its private source
and flags even when the public accessors are shadowed. With new flags, compile
the original pattern again. Unbranded objects inheriting the default matcher
supply observable source and flags properties. Read both before converting
either. Standalone programs that can override Symbol.match require an
observable symbol lookup before this case can be admitted.

## Measurements

On the December 5 fast integration at `257e3d7d842d`, the complete original
ES5 families `S15.10.3.1_A1_T1–T5` and `S15.10.4.1_A1_T1–T5` passed 0 of
10 files. With this port all five construction files pass. All five function
files reach the independently tracked RegExp prototype catalog omission.
The live constructor read and `RegExp(r) === r` pass in individual Wasm
probes. Each of the remaining files subsequently executes `r.indicator = 1`.
That write alone traps during the prototype lookup. Defining the own property
and reading it through the same returned reference works.
Four of the five gains belong to the 269-file subset selected from public
main's edition report. Both normal test262 variants used the standalone
WasmGC execution path.

The focused differential tests compare observable constructor identity,
getter and coercion order, explicit flag replacement, independent lastIndex,
and the behavior of an unbranded inherited matcher against Node.


Against the 25 selected cases including newer-edition controls, seven
previous runtime failures passed, including five files in the original
269-file subset. One baseline compile timeout passed on its isolated rerun,
giving four baseline passes and eleven candidate passes. All 25 verdicts on
the publication branch based on #7821 matched the fast integration.
The complete pinned Acorn corpus retained 23 of 23 exact ASTs.

All 14 default JS-host binaries were byte-identical to the fast integration's
controls, including the complete Acorn 8.16.0 corpus and driver.
