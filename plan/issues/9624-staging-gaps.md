---
id: 9624
title: "Prepared path: general gaps that the staging tests of test262 showed"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: medium
feasibility: medium
reasoning_effort: high
task_type: bug
area: ir
es_edition: multi
goal: ir-full-coverage
sprint: current
related: [8887, 7732, 8589, 8593, 8337, 8587]
---

# #9624 — general gaps that the staging tests showed

## Problem

Nearly every file of `staging/sm` that still fails has a cause of its own (measured on 2026-12-25, main d281d98a00 with
the open PRs). These are the causes that ordinary programs meet too. Each ended the program or refused it:

| Program | Before |
| --- | --- |
| `BigInt(1e19)` | run-time abort outside [-2^63, 2^63) |
| `o instanceof F.bind().bind()` | run-time abort |
| an `exec` that answers a proxy (#8887), a RegExp method called on a proxy | run-time abort |
| `new Array(...list)`, `new C(...list)` where `C` holds a built-in | run-time abort |
| `String.fromCharCode.apply(null, codes)` with more than 10,000 codes | run-time abort |
| `return new Proxy(…)` in a derived constructor | run-time abort |
| `delete a?.b` | compile error |

## Implementation Plan

- `bigint-realm-bodies.ts`: `js.object.bigint-from-number` is exact for every integral number. It writes the mantissa's
  limbs and reuses `canonicalCarrier` of the arithmetic, whose locals become `resultLocals`. The range test and the abort
  in `dynamic-bigint.ts` go.
- `dynamic-bound-construction.ts`: the walk of a bound constructor (`unwrapBound`) also serves `instanceof`, which stops at
  a bound function with a @@hasInstance method of its own. InstanceofOperator is written once per site instead of twice.
- RegExp family: reads and writes of the receiver and of `exec`'s answer go through `getNamedOf` and `objectOperation`,
  which are the realm's own bodies in a program without proxies; IsRegExp and the @@method lookup of the String methods
  (`getSymbolProperty`) ask a proxy the same way. `source-plain-objects.ts` holds the @@methods in a program with proxies.
- `new-target-survey.ts`: the callee of `new C(...list)` counts like the target of `Reflect.construct`.
- `dynamic-function-methods.ts`: the limit of a list is 120,000, about V8's, and past it a RangeError as in V8.
- `optional-chain.ts`: a chain has an end (`ChainEnd`), what it does with its last member: read it, or delete it.

Acceptance: each program above agrees with node, a program without them keeps its bytes, and each part reuses what is there.

## Result

`tests/issue-9624-staging-gaps.test.ts` agrees with node. Twelve files of `staging/sm` more pass: Array/{concat-proxy,from-iterator-close}, BigInt/Number-conversion-rounding,
Function/{function-bind,has-instance} and RegExp/{match,replace,search,split}-trace, RegExp/toString, String/fromCodePoint, expressions/optional-chain-tdz.

Sizes in bytes, main beb8ed2a71 against this change (2026-12-26):

| Program | Before | After |
| --- | --- | --- |
| derived classes; a proxy without RegExp | same | same bytes |
| optional chains (console.log holds `bind`) | 436,652 | 436,606 |
| `instanceof` of a bound function | 43,512 | 43,192 |
| the same, with `Symbol.hasInstance` | 69,637 | 69,546 |
| BigInt arithmetic | 80,266 | 80,437 |
| RegExp and String methods beside a proxy | 202,549 | 298,658 |
| `new A(...list)` | 562,672 | 564,130 |

Still a run-time abort: `new C(...list)` where `C` holds RegExp, Function or Proxy, a species that is a proxy of RegExp, and
the realm's flag getters (`get RegExp.prototype.flags`) with a proxy as `this`. V8 reads the first element before the
RangeError of an oversized `apply`, js2 does not.

A program with a proxy and a RegExp grows by half: a String method hands the proxy's traps its @@symbol (`"a".split(p)`), so
such a program holds every @@method of %RegExp.prototype%, where it answered without asking the proxy or aborted before.

`iterated-values.ts` takes what the source iterates out of `source-plain-objects.ts`, which had grown past 1,500 lines with main.
