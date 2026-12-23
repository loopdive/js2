---
id: 8784
title: "Prepared: deleting a built-in method the realm does not hold succeeds without a word"
status: ready
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: m
sprint: current
feasibility: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
related: [7671, 8758]
---

# #8784 — a delete the realm does not notice

```js
const root = Object.getPrototypeOf({});
delete root.toString;
Number({}); // TypeError: Cannot convert object to primitive value
```

On the Prepared path (main 60e79b10b5, 2026-12-23) this is NaN, a wrong answer.

- **Cause:** the program never names `Object.prototype`, so the realm does not hold its `toString`, and later conversions
  take the missing method for one the realm left out.
- **Place:** the realm's [[Delete]] of an ordinary object, which finds no property and answers `true`, as for a key the
  object never had. `delete Object.prototype.toString` is right: there the realm holds the method.

## Proposal

A delete of a built-in member that the realm does not hold must make the realm hold it, or abort by name. If the
selection already sees a delete with that constant key on a prototype, holding it is cheap
(`native-realm-requirements.ts`). The abort needs no new analysis and also covers a computed key.
