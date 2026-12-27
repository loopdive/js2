---
id: 10224
title: "A `next` on a prototype that replaces that of a generator counts as never run"
status: backlog
created: 2026-12-27
priority: low
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: generators
goal: correctness
related: [9943, 10222]
---
# #10224 — A `next` on a prototype that replaces that of a generator counts as never run

## Problem

    function* g() { yield 1; }
    var a = g(), p = Object.create(Object.getPrototypeOf(a));
    p.next = () => { ran(); return { done: true }; };
    Object.setPrototypeOf(a, p);
    for (const x of a);

Node calls `p.next`. The object flow says that nothing runs it, so its code is left out (#9943) and the program traps with
`unreachable`. The same holds for `g.prototype = { next() {…}, [Symbol.iterator]() { return this; } }`. Assigning
`g.prototype.next` on the prototype that the generator has works. Found by the review of #10222, main 7a5438c442.

Likely cause, not proven: `BuiltIns.iterator` stores the steps on the iterator itself and marks them as always there, so a
call of `next` never looks at the prototypes.

## Acceptance criteria

- The programs above answer as in Node, as rows of `tests/issue-9943-functions-that-never-run.test.ts`.
- Classes used with generators keep their fixed layout (`tests/issue-8948-sealed-instances.test.ts`).
