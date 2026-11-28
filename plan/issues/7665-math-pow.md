---
id: 7665
title: "Math library slice 2: Math.pow and ** from V8's own pow algorithm"
status: done
created: 2026-11-28
updated: 2026-11-28
completed: 2026-11-28
priority: high
feasibility: hard
reasoning_effort: high
task_type: implementation
area: stdlib, ir, compiler
goal: ir-full-coverage
sprint: current
horizon: l
es_edition: ES5
assignee: ttraenkler/claude
related: [7566, 7666, 7354]
---

# #7665 — `Math.pow` and `**` in the math library

## Problem

`Math.pow` and `**` share one self-hosted body, `Math_pow` in `src/stdlib/math.ts`: a special-value ladder,
square-and-multiply for integer exponents, and `exp(y * log(x))` otherwise. It is wrong on about half of
non-trivial inputs (`Math.pow(2, -1074)` is 0, `Math.pow(0.5, -2.5)` is good to 8 digits). 105 ES5 test262 files
call `Math.pow`, and line 35 of `harness/propertyHelper.js` (`Math.pow(2, 32) - 1`) is where about 900 ES5 tests
stop on the Prepared path. This is slice 2 of [#7566](7566-correct-math-library.md); the Prepared admission is
#7666.

Owner ruling on #7566's open question 1: the reference is V8's own `pow` (the fdlibm-derived body of
`src/base/ieee754.cc`, which node 22 runs on every platform). Where a newer node uses the platform's `pow`, the
rule is "same kind and at most 1 ulp".

## Implementation Plan

- **Module.** `src/stdlib/math/pow.ts`: one dialect source body `Math_pow` with V8's notices, exported as
  `MATH_POW` and placed in `MATH_LIBRARY` after `MATH_LOG`. `**`, `**=` and `Math.pow` already resolve to the
  function named `Math_pow`, so they share it without a change at the call sites.
- **Reused.** The three word helpers of slice 1 (`__f64_hi`, `__f64_lo`, `__f64_from_words`) for every word
  read, word write and "clear the low word"; the registry's `callees` for emission order; the accuracy test's
  compile-and-compare harness.
- **Deleted.** `POW_SOURCE` and its registry row in `src/stdlib/math.ts`; the `["math.exp", "math.log"]`
  dependency of the `math.pow` provider in `src/ir/runtime/manifest.ts`, which the new body no longer has.
- **Test.** `tests/math-library.test.ts` gains a pair set and a `pow` block for `Math.pow` and `**`:
  - exact agreement where every correct implementation agrees (special values of ES5 15.8.2.13, exactly
    representable results);
  - elsewhere the same kind as the running node and at most 1 ulp from it;
  - a wrong twin for each rule. Nothing is stored.
- **Code quality criterion.** One `pow` body in the tree; no second word-access helper; no file over 300
  lines; no budget grant; `tests/math-library.test.ts` keeps one compile helper and one comparison shape for
  unary members and pairs.

## Acceptance criteria

- `Object.is` agreement with node 22 on the whole pair set for `Math.pow` and `**` on standalone, and on one
  `wasi` and one `gc` program.
- Programs without `pow`/`**` are byte-identical on standalone, wasi, gc and linear.
- `built-ins/Math/**` 308/327 and `language/expressions/exponentiation/**` 41/44 on the ordinary standalone
  lane, before and after.

## Result (2026-11-28)

All numbers: node 22.23.4 (V8 12.4), x86-64, glibc 2.39. Pair set: the 9,961 pairs `tests/math-library.test.ts`
generates from its fixed seed (special-value grid 43 × 57, the 855-pair integer grid with both base signs, 5,300
random pairs in six ranges, 500 random bit patterns). "Wrong kind" as in #7566 Finding 2.

### The reference is not fdlibm's `pow`

A faithful port of fdlibm's `e_pow.c` agreed with node 22 on only 9,689 of the 9,961 pairs (272 one ulp off).
V8's body computes the final quotient as `(z * t1) / ((t1 - 2) - (w + z * w))`; fdlibm computes
`(z * t1) / (t1 - 2) - (w + z * w)`. With V8's grouping the port agrees on every pair. `pow.ts` says so above the
body. Nothing else differs from fdlibm.

### Agreement with node 22

| | exact | 1 ulp off, same kind | further off | wrong kind |
| --- | --- | --- | --- | --- |
| `Math.pow`, old body | 5,493 | 536 | 3,926 | 6 |
| `Math.pow`, new body | **9,961** | 0 | 0 | 0 |
| `**`, old → new | 5,493 → **9,961** | 536 → 0 | 3,926 → 0 | 6 → 0 |

- Same result on `wasi` and `gc`: 9,961 / 9,961 for both spellings.
- `a **= y`, `x ** 3`, `2 ** y` and a nested `Math.pow`: 9,961 / 9,961 each (standalone and gc).
- The body run as JavaScript against node on 4,000,000 further random pairs in eight ranges: no disagreement.
- Special values of ES5 15.8.2.13 (972 pairs of the set): all agree. The old body returned `-0` for
  `pow(-0, 0.5)`, `NaN` for `pow(-Infinity, 0.5)` and `0` for `2 ** -1024` and `2 ** -1074`.
- Exactly representable results (1,144 pairs: integer powers and powers of a power of two, found with BigInt):
  all exact. On a wider grid (bases -40..40, exponents -60..60) node 22 itself is exact on all 1,796
  representable results and within one ulp of the correctly rounded value on all 9,438.
- `Math.pow(2, 32) - 1` is 4294967295.

### How the test holds on a node with a different `pow`

Node 24 and 25 could not be run here. The test therefore asserts `Object.is` only on the 2,116 pairs where every
`pow` with an error below one ulp must return the same double, and "same kind and at most one ulp from the
running node" on the other 7,845. No value is stored; each rule has a wrong twin (the result scaled by two ulp)
that must fail. Against the old body 4 of the 8 tests fail.

Stand-in for node 24/25 on Linux: glibc 2.39's `pow` called through `ctypes`, behind the special cases V8's
wrapper applies. Under the test's rules: 2,116 / 2,116 equal; of the 7,845 others 7,214 equal, 631 one ulp off,
none further and none of another kind. This is a simulation, not a run of node 25.

On node 22 the test alone would accept a result one ulp off on the 7,845 rounded pairs. The exact count above was
measured with a scratch script, not by the test.

### Members that depend on `pow` or share its helpers

No library function calls `Math_pow`. `pow` no longer calls `Math_exp` or `Math_log`, so a `pow`-only module
does not carry them. `exp` and `log` are untouched and still agree on all inputs of the test.

### Cost (standalone; median of 7 runs of 2,000,000 calls in a Wasm loop)

| | old | new |
| --- | --- | --- |
| module with only `Math.pow` (a module without Math: 11,405 B) | 13,796 B | 13,745 B |
| integer exponent, x in [1, 3), y = 0..15 | 25 ms | 195 ms |
| fractional, x in [0.5, 100), y in [-3, 3) | 100 ms | 235 ms |
| base near 1, y up to 1000 | 63 ms | 220 ms |

- The new body makes 23 calls to the word helpers per `pow`, at roughly 2.3 ns each: the engine does not
  inline them. A fourth leaf that clears the low word in one step was measured and not kept (it would be a new
  word helper): 195 → 159 ms, -56 B. Inlining the leaf bodies at call sites, already named as a follow-up in
  #7566, removes most of the gap.
- Integer fast paths: the old square-and-multiply loop is gone because it does not give node 22's value
  (`5 ** -5` was 0.00032; node 22 and the new body give 0.00031999999999999997). Kept, because the reference has them: `y = 1` returns x, `y = -1` returns `1 / x`, `y = 2`
  returns `x * x`, `y = 0.5` returns `sqrt(x)` for a non-negative x.

### No regression

- test262, ordinary standalone lane, all 371 files of `built-ins/Math/**` and
  `language/expressions/exponentiation/**` (`scripts/run-test262-paths.mts --standalone`): 308/327 and 41/44
  before and after, the same 22 non-passing rows.
- Equivalence files that use `Math.pow` or `**` (9): all green before and after.
- 18 root test files that mention `pow` or the registry: same result before and after, apart from the one
  assertion named under deviations. Four are red on both
  (`issue-1236` 3, `issue-2766` 1, `issue-3522` 2, `issue-3518-provider-verification-ownership` 1), with the same
  failing tests.
- Byte identity, against main 24ce87a317: 28 programs without `pow` or `**` (among them `exp`, `log`, `sqrt`, the trig, hyperbolic and
  ES2015 members) are identical on standalone, wasi and gc; on linear 13 are identical and 15 fail to compile with
  the same error before and after.
- Constant folding (`src/codegen/literals.ts`, `expressions/misc.ts`, `codegen/index.ts`, `ir/key-values.ts`)
  evaluates `left ** right` in the compiler's own node and never calls the runtime body; unchanged.

### Deviations from the plan, and things found

- `src/ir/runtime/manifest.ts`: the `math.pow` provider listed `math.exp` and `math.log` as dependencies. With
  the new body the compile failed ("provider selfhost.math.exp did not materialize Math_exp"), so the list is
  removed, and the assertion of that list in `tests/issue-3526-ir-runtime-manifest.test.ts` now expects none.
  Nothing else under `src/ir/` changed.
- Step 0 of the plan (run the pair set on CI's node) was replaced by the glibc stand-in above.
- A folded literal (`5 ** -5` written in source) takes the value of the node that runs the compiler, while a
  computed one takes the body's. On node 22 they are equal; on a node with the platform's `pow` they can differ
  by one ulp. Not new, not changed here.
- The notice in `pow.ts` is the one slice 1 wrote from memory; compare with upstream before release.

### For #7666 (Prepared admission)

- `MATH_POW` is a `source` entry of `MATH_LIBRARY` with arity 2 and three callees, all `build` leaves
  (`__f64_hi`, `__f64_lo`, `__f64_from_words`); `mathLibraryClosure(["pow"])` returns those four, callees first.
- `Math.pow`, `**` and `**=` all resolve to the one function named `Math_pow`; the `math.pow` provider has no
  provider dependencies any more.
- The body is a pure `(f64, f64) -> f64` leaf: no allocation, no module state, no loop, no trap.
