---
id: 8693
title: "Prepared IR path: `class extends` a proxy of a function that is no constructor stops instead of throwing a TypeError"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: medium
horizon: s
feasibility: easy
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: current
parent: 7838
depends_on: [8470]
related: [8167, 8441, 8602, 8694]
---

# #8693 — `class extends` a proxy of a function that is no constructor

## Problem

`class A extends p {}` with `p = new Proxy(() => {}, {})` stops at run time (`__js_value_unsupported_at`). Node throws a
TypeError at the class definition: a proxy has [[Construct]] only where its target has one (§10.5.14 step 7), and
ClassDefinitionEvaluation asks IsConstructor before it reads `prototype` (§15.7.14 step 8.f).

**Measured** on 35c39690d3 (main 4d55a254a3 with PRs 8421, 8484 and 8575), 2026-12-23, standalone Prepared path, one
program per row, compared with Node:

| Heritage                     | Node      | Prepared      |
| ---------------------------- | --------- | ------------- |
| an arrow function            | TypeError | TypeError     |
| a bound arrow function       | TypeError | TypeError     |
| a proxy of an arrow function | TypeError | run-time stop |

**Yield, by a run** (the same code and date): two test262 files stop here and at nothing before it,
`language/statements/class/subclass/superclass-arrow-function.js` and `superclass-generator-function.js`. In both the proxy
is the last of three cases, so both should pass.

## Cause

`classHeritageAlgorithm` (`src/ir/program/dynamic-class-heritage.ts`) splits the heritage with `kindChain`, whose arm for a
proxy is the general stop. The algorithm has no case for a proxy.

## Implementation Plan

One module: `src/ir/program/dynamic-class-heritage.ts`.

- The heritage is split with `answeringProxies.kindChain`, as every other site that answers a proxy does.
- New case `proxy`: `proxyBase` (`dynamic-proxy-invocation.ts`) gives the innermost target without running a trap, and
  `whereConstructor` asks it. No: the `notConstructor` answer that is there. Yes: the stop, now by name.
- Lands before #8602 (PR 8584), which holds the same question as a local function in `proxyConstruct` ("is the innermost
  target a constructor"). PR 8584 merges the two calls into that helper when it takes this change in. No new helper here, no
  new intrinsic.

**Left out:** a proxy of a real constructor. Reading its `prototype` runs a trap, and the realm links a constructor to a
function only (`js.object.link-constructor-heritage`).

### Acceptance criteria

- A proxy of an arrow function, a generator function, a method and a bound arrow function, and a proxy of such a proxy: a
  TypeError as in Node, and no trap runs (the `get` trap of the test throws).
- A proxy of a class and of a function: the named stop, no wrong answer.
- A program without `Proxy` or without a derived class compiles to the same bytes.
- Quality: no second walk to the innermost target and no second IsConstructor.

## Result

**Measured** 2026-12-23 on 0312aa5a1e (PR 8575, main 4d55a254a3) with and without this change, standalone,
`TEST262_COMPILER_PATH=ir`:

- test262: `superclass-arrow-function.js` and `superclass-generator-function.js` go from fail to pass. The other 12 files
  that have a derived class and use `Proxy`, themselves or through a harness file, keep their verdict.
- Bytes: the 33 programs with `extends` that could be taken from the tests of #8167, #8329, #8441 and #8470 as plain text
  compile to the same module as before.

The two calls stand side by side here until PR 8584 merges them into its helper.

**Known gap** (review, 2026-12-23), older than this change: under `extends`, a proxy of a bound proxy of an arrow function
still ends at the stop "call of a Proxy" instead of a TypeError.
