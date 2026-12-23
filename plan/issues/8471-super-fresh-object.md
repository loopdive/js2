---
id: 8471
title: "Prepared IR path: every `super(…)` of a constructor constructs a new object"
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
related: [8167, 8337, 8470]
---

# #8471 — Prepared IR path: every `super(…)` of a constructor constructs a new object

## Problem

A derived class's [[Construct]] makes one new object and hands it to every `super(…)`
(`src/ir/classes/derived-constructors.ts`, #8167). The specification makes one per construction of the base. The
difference shows where `super(…)` runs more than once (standalone Prepared path, 2026-12-22, head 474d83a909):

```js
class A { constructor(a) { this["k" + a] = a; if (a === 1) throw 0; } }
class B extends A { constructor() { try { super(1); } catch (e) {} super(2); } }
Object.keys(new B()); // node: k2; Prepared: k1, k2

class C { constructor(a) { this.a = a; } }
class D extends C { constructor() { super(3); try { super(5); } catch (e) {} } }
new D().a; // node: 3; Prepared: 5
```

A parent that keeps its `this` sees the same object twice.

## Implementation Plan

In #8470: the same copied construction in `superConstruct` is the cause of both, and its removal fixes both.

## Result

`tests/issue-8470-super-construct.test.ts`, row "each super(…) makes its own object", runs both programs above, a parent
that keeps its `this`, and the built-in parents `Object` and `Array`. All agree with node.
