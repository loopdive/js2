---
id: 8669
title: "Prepared IR path: a constant key of Object.prototype is not found where the program holds no Object.prototype"
status: ready
created: 2026-12-23
updated: 2026-12-23
priority: low
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: current
related: [8651, 8574, 8142, 7574]
---

# #8669 — `"toString" in {}` stops the program

## Problem

Each line is a whole program. It stops on main (measured 2026-12-23, `26e87f36` or newer, standalone) and on the branch
of #8574:

```js
"toString" in {}; // "property presence can depend on unpopulated realm properties"
typeof { x: 1 }.toString; // "member read 'toString' … Object.prototype's own, which the realm lacks"
```

The same lines answer where the program holds Object.prototype for another reason: it reads `Object.prototype`
somewhere, or it has `k in o` with a computed key.

## Cause

`programObjects` (`src/ir/objects/source-plain-objects.ts`) decides from the source which built-ins the realm holds. A
constant key of Object.prototype, in `in` or in a member read, does not ask for Object.prototype, so the run-time
check finds it missing.

The review of #8651 saw this as "naming `Object.getOwnPropertyDescriptors` without calling it stops the program". That is
the same gap: before #8651 the static was not available, and a program that names such a static holds all of
Object.prototype. `Object.keys`, `getOwnPropertyNames`, `freeze` and `Reflect.ownKeys` stop these lines on main too, and
so does a program without any of them.

## Measured (2026-12-23, main `85432353`)

No test262 file from ES5 to ES2026 stops for this reason; 16 ES2027 files do. A lower bound, from a search of the
source and a run of the 114 files it found (`TEST262_COMPILER_PATH=ir`, standalone; without Temporal, `intl402` and
`staging`). The search takes a constant key of Object.prototype before `in` (6 files), or as a member that is neither
called nor written (108); `constructor` only beside `Object`. Harness code does not count.

The 16 files are `built-ins/Object/prototype/__defineGetter__` and its three siblings. The realm lacks these methods
altogether, so they need the methods, not this issue.

## Implementation Plan

Open. A gap for ordinary programs, without a test262 file before ES2027. To decide first: what it costs to ask for
Object.prototype at each constant key of it. `.toString` is common, so the size of ordinary programs has to be
compared; asking for the one method instead of the whole object may be enough.

### Acceptance criteria

- The two programs agree with node, alone and beside each key-list function.
- Code quality: one rule in `programObjects` for `in` and member reads, not one per message.
