---
id: 10715
title: "A private method runs although the analysis says that nothing runs it"
status: done
sprint: current
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
language_feature: classes
goal: correctness
related: [9943, 8839, 9523]
---

# #10715: A private method that the analysis loses

## Problem

A function that nothing runs gets no code (#9943). This program traps with `unreachable`:

```js
class A {
  #m() {}
  constructor() {
    globalThis.later = () => { globalThis.last = () => { this.#m(); }; };
  }
}
const a = new A();
globalThis.all = [a, A];
globalThis.put = (value) => { a.__proto__ = value; };
later();
last();
```

It came up in a server on the sockets of WASI that also has Node's library: `HostSocket.#read`
(`wasi/bindings/net/outside.js`) had no code.

## Cause

A cell of the object flow (`src/ir/analysis/object-flow/objects.ts`) that holds an unknown value stops to list the
objects that code outside the file has, because the unknown value stands for them. That is right for a method with an
ordinary name, which other code can call. Nothing outside the class can call a private one, and `this.#m()` looks for it
on the prototype that the cell no longer lists. Three ways lead there:

1. An unknown value is stored as the prototype of the object.
2. Something is stored in the class under a key that the file does not spell, as Node's `makeSafe` does. The analysis
   took it for a new `A.prototype`, which nothing can change.
3. The parent of a class is unknown. What `super()` returns gets the private methods, and the analysis dropped it where
   it is unknown itself (found by the review).

## Implementation Plan

All in `src/ir/analysis/object-flow/`:

- `AbstractObject.inherit` takes what an object is made with, which `ProgramFlow.objectAt` did itself, and remembers it.
- `AbstractObject.read` looks for a private name on those prototypes too where the cell is open. For other names
  the unknown value stands for what that code has, as before.
- `AbstractObject.read` of `prototype` of a class finds only what the language put there.
- `AbstractObject.addPrototype` replaces two copies of the same filter.
- `Functions.constructParent` counts what an unknown parent returns as anything.

### Acceptance criteria

- The three ways are cases of `tests/issue-9943-functions-that-never-run.test.ts`, against Node and compiled.
- No list of names or of files.
- The analysis of a large program takes no longer.

## Result

The program above runs. All five cases fail without the change. Calls that the analysis follows (the measure of its
work that does not depend on the machine; 2026-12-31, before on d307630f06, then with the change): argparse 2,532,846 and
2,405,440, js-yaml 4.3 1,022,226 and 1,022,086, js-yaml 3.15 775,981 both, esprima 1,150,079 both, acorn 1,223,054 both.
1,379 random programs with classes, handed out in many ways, were compared with Node: none is wrong only with the
change, 23 are right only with it.

Red before the change too: `finishes the analysis of Lodash` in `tests/issue-10215-unknown-key-of-built-in.test.ts` needs
more than 700,000 calls on d307630f06, where the test allows 600,000.
