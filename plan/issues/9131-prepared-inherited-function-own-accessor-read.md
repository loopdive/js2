---
id: 9131
title: "IR Prepared: a static accessor named `constructor` inherited through a class heritage aborts on read"
status: backlog
created: 2026-12-24
updated: 2026-12-24
priority: low
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: class
goal: ir-full-coverage
related: [8812, 9088]
---

# #9131 — inherited static `constructor` accessor of a class

## Problem (measured)

```js
class B { static get constructor() { return "g"; } }
class E extends B {}
E.constructor; // "g"
```

On the Prepared path (#9088 branch, 2026-12-24) the read aborts: "member read 'constructor' of a function needs
Function.prototype's properties". The function arm of the member read (`readOwnBeforeInherited`,
`src/ir/program/dynamic-member-reads.ts`) reads only the receiver's own keys and aborts on a miss; `E` inherits the
accessor from `B` (its [[Prototype]]). Not a regression: main aborts the same way.

## Implementation Plan

- In the function arm, look the key up along the program's own prototype chain (`js.object.has`, as `objectRead`
  does) before the abort; the abort stays for a key only the realm's Function.prototype could answer.
- Acceptance: the program above agrees with Node; a key on no program object still aborts by name; 0 pass → not-pass
  on the ES5 sample.
- Code quality: reuse the object arm's chain walk, no second walk.
