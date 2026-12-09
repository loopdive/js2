---
id: 7808
title: "Prepared RegExp construction from an existing matcher"
status: done
created: 2026-12-05
updated: 2026-12-09
completed: 2026-12-09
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

## Implementation Plan

- Module: `src/ir/program/dynamic-regexp-construction.ts` (the one IR arm for
  `RegExp(p, f)` / `new RegExp(p, f)`); backend seam
  `src/backend/wasmgc/resources/native-realm-regexp.ts` (`constructBody`) and
  the carrier layout `src/runtime/wasmgc/values/regexp-carrier-layouts.ts`
  (one new immutable `[[OriginalSource]]` field).
- Reuses `isRealmRegExp`, `hasDefaultRegExpMatch`, `getNamed`,
  `unlessUndefined` and the existing realm construct call; the former
  "RegExp construction from a RegExp" abort arm is removed, not duplicated.
- Acceptance: `tests/issue-7699-prepared-regexp-constructor.test.ts` and
  `tests/prepared-regexp-match-protocol.test.ts` agree with Node; no ES5
  pass→fail on the IR path; JS-host output byte-identical.
- Quality acceptance: the construction stays one arm in its own module
  beside `dynamic-regexp-test.ts`, IsRegExp reuses that module's two
  predicates instead of a new one, the prepared matcher tail is one hook
  (`preparedFields`) for literals, and a program naming `Symbol` is refused
  with the same `gap` as its siblings (`dynamic-string-split.ts`); main already
  refused it at the pattern's ToPrimitive, so no admitted program is lost.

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
