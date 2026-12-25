---
id: 9432
title: "24 rows in 13 root test files fail on main (2026-12-25), the same on Node 22 and Node 25"
status: ready
sprint: current
created: 2026-12-25
updated: 2026-12-25
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bug
area: ir, testing
language_feature: compiler-internals
goal: ir-full-coverage
related: [8483, 7707, 8117, 8753, 7641]
---

# #9432 — root test rows red on main, 2026-12-25

## Problem

Session E (2026-12-22..24) listed 20 root test files as red on main. Rechecked one file at a time with
`npx vitest run <file>` on main `2ccbcec4f1` (2026-12-25 12:43Z), Node 22.23.5, then the red ones again on Node 25.9.0:
**the same rows fail on both**, so none is specific to a Node version.

Green again on this main: `issue-7350-b3a-realm-wrapper-constructors`, `issue-7354-h-script-var-dynamic-home`,
`issue-8417-neutral-runtime`, `issue-7363-prepared-eval-refusal`, `issue-8115-ir-for-of-var-heads`, the four
`issue-7354-g1-*` files, `issue-8518`.

Still red (24 rows in 13 files). "Kind" is a first reading of the assertion, not a proven cause:

| File | Failing rows | What the assertion says | Kind |
|---|---|---|---|
| `issue-3518-prepared-async-frame-plan` | `refuses a semantically valid explicit reject terminator that the adapter cannot emit` | the plan is `planned`, the test expects `unsupported` | likely stale (the adapter can emit it now) |
| `issue-7350-b3b0-wrapper-catalog` | 4 rows of String and Number | the catalog lists 53 String / 11 Number members, the test 46 / 9; Number has 17 own properties, the test expects 15 | stale: members were added |
| `issue-6492-r4b-iterator-binding-statics` | `Iterator.from is the intrinsic's…` | `JS2WASM_EVAL_ENGINE=quickjs but the quickjs provider is not built` | environment: needs `node scripts/build-quickjs-eval-provider.mjs`; not judged |
| `issue-5254` | `shares the gated source preamble…` | `strictRerun` is `undefined` for `Iterator/prototype/chunks/exhaustion-does-not-call-return.js` | likely stale: the assembly changed with #9228 (no stand-in `Iterator` on the Prepared path) |
| `issue-8880-own-symbol-binding-conversions` | `stops where the program reaches the realm's Symbol…`, `refuses a read of the realm's Symbol beside a binding…` | no abort, no refusal | likely stale (the program runs now); check it agrees with node |
| `issue-7363-eval-a4` | `a text that does not lower, never run`, `a text with an unsupported import and an outer lexical binding` | 1 compile where 2 are expected | unclear: the fallback compile no longer happens |
| `issue-7363-lexical-eval` | `preserves a leading hashbang comment…`, `preserves strict refusal when a callback captures an uninitialized lexical cell` | no `<lexical-eval:0>.js` file; refusal expected, program accepted | first row: issue 8753; second: unclear |
| `issue-7673-decimal-to-hex-harness` | 5 `aborts at run time: …` rows, `refuses where a function's refusal is the program's` | no abort / no refusal | stale: the reads work now |
| `issue-7972-prepared-unicode-string-casing` | `retains the primitive call boundary for explicit locale data` | `true` where `false` is expected | unclear |
| `issue-7915-intrinsic-method-descriptors` | `aborts an invoked Date algorithm whose function value is held` | no abort | stale: the algorithm runs now |
| `issue-7354-s-script-var-define-target` | `still refuses a non-writable global name by its binding` | accepted where a refusal is expected | unclear: check against node |
| `issue-8049-prepared-dynamic-widening` | `keeps a ToNumeric compound typed, and a typed receiver's member` | no local slots `f.d`, `g.n`, `h.picked` (`[]`); its node comparison after that line did not run | likely stale (locals shared or in a number region) |
| `issue-7993-flat-oversized-string-literal` | `builds each oversized literal once, however often it is evaluated` | 7 builders where 3 are expected | may be real: the literal is built more than once |

Root tests run only when a PR changes them (pre-push hook, #7707), so these stayed red unseen. #8483 holds an earlier,
disjoint list of red rows.

## Implementation Plan

Per row: decide stale or real. A stale expectation is rewritten to compare with node (preferred over pinning an
internal), with the commit that changed it named in the test. A real one gets its own issue. `issue-7993` first, as
the one that may be a size regression.

Acceptance: all 13 files pass on main on Node 25, with no row deleted without a stated reason.
