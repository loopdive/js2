---
id: 7237
title: "Generic f<T extends Base>(x) keys/for-in trap on subclass instances"
status: done
completed: 2026-12-25
sprint: Backlog
created: 2026-11-04
updated: 2026-12-25
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: codegen
goal: correctness
related: [7216, 7156]
---

# #7237: keys / for-in through a generic `T extends Base` parameter

Noted while planning #7216: the #7216 fix routes receivers by their static
class type. A generic parameter `T extends Base` is not covered.

```ts
class A { a = 1 } class B extends A { b = 2 }
function k<T extends A>(x: T) { return Object.keys(x).join(","); }
export function test() { return k(new B()); } // node "a,b"
```

Reported to trap on all lanes. First step: reproduce on current main on gc,
standalone and wasi, and record base/node per lane. Then extend
`class-arm-tag-guard.ts`'s receiver classification to resolve a type parameter
to its constraint, via `ctx.oracle`, not the raw checker. Never worse than
base.

**Test:** `tests/equivalence/issue-7237-*.test.ts` on 3 lanes.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, its repro `tests/fixtures/closed-issue-repros/7237.ts` agrees with Node on standalone (`tests/issue-9516-closed-issue-repros-4.test.ts`).
