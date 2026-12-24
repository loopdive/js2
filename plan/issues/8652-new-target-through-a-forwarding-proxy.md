---
id: 8652
title: "new on a Proxy without a construct trap in a program with a class or new.target"
status: done
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: s
feasibility: easy
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: current
parent: 8374
related: [8374, 8635, 8606, 8167, 8645, 8661]
---

# new on a Proxy without a construct trap in a program with a class or new.target

Third preparation for the program image (issue 8635).

`new P()` for a Proxy whose handler has no `construct` trap forwards to the target with the Proxy as `new.target` (§10.5.13
step 7). In a program with a class, or with a function that reads `new.target`, it aborted at run time. An image always
provides for `new.target`, because it does not know its consumers, so every such `new` would abort there.

A second fault was behind that abort. A Proxy of a **bound** function constructed the bound function itself. The target then ran
as an ordinary call with the bound `this`: `new (new Proxy(F.bind(self), {}))()` wrote to `self`, and a class threw.

## Implementation Plan

Base: `claude/ir-8602-callable-proxies` (PR 8584), which makes the forwarding path always hold its arguments as a list.

- `src/ir/program/dynamic-proxy-invocation.ts`: the abort and `forwardedConstruct` go away. Forwarding calls `constructList`,
  which `Reflect.construct` and `new` on a bound function use. It walks to the target of a bound function and records the
  function and its `new.target` separately.
- `src/ir/program/dynamic-function-operations.ts`: `constructList` is exported and takes the read of `prototype`, because a
  `new.target` that is a Proxy answers it through its `get` trap. It passes the `new.target` to that read, since the walk can
  replace it.

No second path for a construction, and fewer lines than before.

### The other setting

The plan of issue 8635 also named `catches`, which refuses a throw of a value without a dynamic kind and a read of `stack`.
Nothing has to be built for it: both are named compile errors, and test262 files compile with it already, because the harness
reads a caught value.

### Acceptance

- The Proxy is `new.target`, through several Proxies and with `Reflect.construct`, for functions, classes and bound functions.
- No test262 file that ran to its end stops doing so.

## Result

2026-12-22, compared with PR 8584 at 91bd0081a5:

| Check | Before | After |
|---|---|---|
| All 39 files of `Proxy/construct` and `Reflect/construct` that the sample script takes | 24 run to the end | 26: `trap-is-null-target-is-proxy.js`, `trap-is-undefined-target-is-proxy.js` |
| 368 files, every second of the Proxy, Reflect, `new`, `new.target`, subclass and `bind` directories | 219 run to the end | 220, the first of the two above; no other outcome changes |
| 30 small programs with a Proxy or a bound function as constructor, compared with node | 1 right, 26 abort, 2 wrong or thrown, 1 refused | 21 right, 7 abort, 1 wrong or thrown, 1 refused |

Again on 2026-12-23, on PR 8584 at 4d90e220ee: the 39 files give 24 and 26 as above. Of 247 files, every third of the same
directories, 184 run to the end before and 185 after; no other outcome changes.

What stops now and ran before: a Proxy of a **bound** built-in, `new (new Proxy(Array.bind(null, 7), {}))(8)`. The built-in was
called as a function, which gave the right result only by luck (`Array`, `Error`, `Boolean`) and a wrong one for `Object`, and
ignored another `new.target`. `new` on the bound built-in without a Proxy stops as well.

What stays as before:

- `super(…)` in a program that reads `new.target` is refused (issue 8167).
- These abort: every built-in tried as the target (`Array`, `Object`, `Error`, `Date`, `Map` and others), a class that extends a
  Proxy or a bound function, a bound Proxy, a revocable Proxy, a handler that is a Proxy, and a `prototype` that is a function.
- `Reflect.construct(F, args, P)` with a Proxy only as the third argument throws. It does not go through this code: issue 8645.
  (Issue 8661 was the same case and is closed as its duplicate.)
