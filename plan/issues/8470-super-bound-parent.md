---
id: 8470
title: "Prepared IR path: `super(…)` calls a parent made with `bind` instead of constructing it"
status: done
assignee: ttraenkler/claude-ir-8470-super-construct
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: current
parent: 7838
depends_on: [8441]
related: [8167, 8337, 8471]
---

# #8470 — Prepared IR path: `super(…)` calls a parent made with `bind` instead of constructing it

## Problem

`superConstruct` (`src/ir/program/dynamic-class-heritage.ts`) takes a bound function for a source function, since both
have a source closure's layout, and calls it. Its bound `this` then receives the parent's writes. Found in the review
of PR 8484 (2026-12-22, head 474d83a909, standalone Prepared path):

```js
var t = {};
function Q(a, b) { this.s = a + "/" + b; }
var X = Q.bind(t, "b");
X.prototype = {};
class B extends X { constructor(...a) { super(...a); } }
new B("c").s; // node: "b/c"; Prepared: undefined, and t.s is "b/c"
```

With a bound class as the parent it throws a TypeError where node constructs. Older than #8337; the spread plays no
part.

## Implementation Plan

#8471 has the same cause: `superConstruct` (`src/ir/program/dynamic-class-heritage.ts`) holds a second, simpler copy of
`new`'s construction of a source function. The copy goes; both answers follow from that, so both land together.

1. **`superConstruct`** constructs a source parent with `ordinaryConstruct`, whose `readPrototype` parameter answers
   new.target's `prototype`: the [[Prototype]] of the object the derived class's own [[Construct]] made. That object is
   only read for this. Each `super(…)` so makes its own object (#8471).
2. **A bound parent** is walked to its target by `unwrapConstructor` (`dynamic-bound-construction.ts`), as for `new` and
   `Reflect.construct`, with the bound arguments first (§10.4.1.2). Only a program that holds `bind` gets the walk.
   new.target can be the bound parent itself (`Reflect.construct(B, [], P)` with `class B extends P`), and P's target
   then takes its place. So the derived constructor's frame (`derived-constructors.ts`) carries new.target, which its
   trampoline has taken already, and `super(…)` passes it on; the new object's prototype is read again only where the
   walk replaced it.
   Who passes new.target: `ordinaryConstruct` records it for its callee (`js.closure.publish-construct`), the derived
   class's trampoline takes it into the frame, and `super(…)` hands it to `superConstruct`, which gives it to the
   parent's `ordinaryConstruct`. A built-in parent gets the prototype read from it (`SuperOperands.prototype`), not
   new.target itself.
3. **A built-in parent** (`dynamic-builtin-super.ts`, #8441) takes that prototype in place of the shared object, from
   which each arm read it; `Object` makes an ordinary object from it.

**Code quality acceptance.** No new module and no new helper; the copied construction is deleted.

**Correctness acceptance.** `tests/issue-8470-super-construct.test.ts` agrees with node; the tests of #8167, #8441 and
#7560 keep their answers; no pass lost in the files with a derived class.

## Result

Measured 2026-12-22, standalone, `TEST262_COMPILER_PATH=ir`: the 263 test262 files under `class/subclass`,
`class/subclass-builtins`, `class/definition`, `expressions/super` and `Reflect/construct` that hold a derived class or
`super(…)` keep their answers, file by file (151 pass, 104 compile errors, 8 fail). Head: this change with main
073e74bdea, which holds #8441. Base: 283b04e81b, #8441 at 12d272963c with main f1df84e337. No test262 file waits for the
fixes; the four programs of the new test do.

The change does not slow the test "Map and Set read the adder a subclass defines" of #8441, which had passed its limit
of 240 s; those runs were long because of the machine's load. Measured 2026-12-22 back to back in one slot, #8441 at
6479bf4f48 against this change on it, user and system time:

|                                                        | #8441          | This change    |
| ------------------------------------------------------ | -------------- | -------------- |
| The test's program, compiled and run (two runs)        | 18.8 s, 18.1 s | 18.1 s, 17.0 s |
| The test, the whole vitest process (one run each)      | 133.6 s        | 124.9 s        |
| The same runs of the test, wall time by vitest's count | 110.0 s        | 111.4 s        |

Found in the review of PR 8575 and fixed in it: with new.target the bound parent itself, the object got the bound
function's `prototype` instead of its target's. The case is a row of the test.

Not changed, each named at select or at run time: a proxy as parent, and a program that reads `new.target` beside a
derived class.

Where the target replaces the new.target, a `prototype` getter on the bound function runs once more than in node: the
class's own [[Construct]] has read it already.
