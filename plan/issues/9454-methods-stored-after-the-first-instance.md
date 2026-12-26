---
id: 9454
title: "A method that is stored after the first instance is a direct call"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
complexity: S
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8948, 9045, 9099, 9117, 9410]
assignee: "ttraenkler/claude-octane"
---

# Direct calls of methods that are stored late

## Problem

A call of a method on a proven instance is direct only where the method was on the prototype before the first instance. Octane's crypto
chooses the method for its inner loop at start-up, when instances exist already:

```js
setupEngine = function (fn, bits) { BigInteger.prototype.am = fn; … };
BigInteger.ZERO = nbv(0);
setupEngine(am3, 28);
```

So `this.am(…)` finds `am3` or undefined by the facts, and every call of it went through the function object with eight boxed values.

### Measured on 9b200670f5

One run makes 66,387 calls of `am3` with 744,193 turns of its loop, about 11 for each call (counted in node). In the profile (wasm-opt O4,
node 22.24) `am3` has 76 % of the time, `bnpSquareTo` 7 %, `montReduce` 6 %. Experiments on the source, CPU per run in µs, minimum / median
of 4 alternating processes on a shared box:

| Change of the source | µs |
| --- | --: |
| none | 9122 / 14014 |
| `am` stored as a function expression before the first instance | 6850 / 10606 |
| the same, and `x = x \| 0` for the five numbers | 8759 / 11738 |
| only `x = x \| 0` for the five numbers | 9539 / 13309 |

The call is the lever, and integers as arguments are none by themselves.

## Implementation Plan

1. `objects.ts`: `onlyValue(name)`, the one object that every store under a name gives. It shares its conditions with `onlyStore`.
2. `sealed-constructors.ts`: such a value on exactly one of the prototypes makes the key one of the `keptKeys`, whenever it is stored.
   The global that keeps an inherited value already looks again as long as it finds undefined, so reads need no change.
3. `sealed-invocations.ts`: a call says when it finds no method: `lacksMethod` is `never`, `on others` or `until stored` and replaces the
   flag `mayLackMethod`. A method that a condition stores before the first instance is `until stored` too.
4. `sealed-calls.ts`: `until stored` reads the kept value before the arguments run, and throws after them where it is absent.

- **Correct because** nothing replaces, deletes, hides or shadows the method, or the key is not kept. The only thing that changes is whether it is there.
- **Quality criterion:** no new module, no second dispatch, one description of a missing method.

## Result (2026-12-25)

CPU per run in µs, wasm-opt O4, node 22.24, processes that alternate with the base 9b200670f5, minimum / median, 6 rounds for crypto, 4 for
the others (3 for richards and deltablue), load 1 to 5:

| | Base | #9454 | V8 |
| --- | --: | --: | --: |
| crypto | 8648 / 9026 | 6976 / 7605 | 2319 / 2961 |

- The modules of richards, deltablue, raytrace, navier-stokes and splay are byte for byte those of the base, so they cannot change. crypto
  after wasm-opt grows from 403597 to 415278 bytes.
- `am3__body_0` takes the numbers as f64 and gives one. Ten call sites go to it, each after a test whether `am` is there.
- Random programs that store, replace, delete, freeze and shadow such a method and call it with missing, extra and other arguments:
  380 agree with node or fail in a run-time abort or endless recursion (39; 30 of them were tried on the base and fail there alike). In 210 programs of the
  same generator 86 have such calls, 184 in all.

## Open

- **The next lever is the carry of the loop.** `am3` still has 84 % of the time, 23 cycles for a turn. Its sum
  `xl * l + … + w_array[j] + c` and the carry `c` are f64, and each turn converts them to an int32 and back, one after the other. The facts
  cannot call them int32, but the range of `(l >> 28) + (m >> 14) + xh * h` fits an i64. With only that and a test of the element
  changed by hand in the module's text, a run takes 6118 / 6754 instead of 7059 / 11053 (4 rounds, on a busy box). The elements stay doubles.
- One of several functions, chosen by a condition at start-up (`install(fast ? a : b)`), stays an ordinary call.

## Review (2026-12-25)

An agent with fresh context ran 125 written and 206 random programs and found no fault of this change; the 10 random programs that differ
from node fail the same way before it. Its remarks on duplicated predicates and a false header are fixed: `oneObject` serves `steadyObject`
too, and a maker keeps the values under its keys instead of finding them twice. Not taken up: splitting `sealedCallLowering`, 40 lines
with one order of evaluation.
