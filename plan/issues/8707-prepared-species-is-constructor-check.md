---
id: 8707
title: "Prepared: Promise.prototype.finally does not refuse a species that is no constructor"
status: backlog
created: 2026-12-23
updated: 2026-12-23
priority: low
horizon: s
sprint: backlog
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
parent: 7354
related: [8096, 8684]
---

# Prepared: Promise.prototype.finally does not refuse a species that is no constructor

## Problem

`speciesConstructor` (`src/ir/program/dynamic-promise-capability.ts`) leaves out step 6 of §7.3.22: a species that is
neither nullish nor a constructor is a TypeError. `then` finds it when it constructs the species; `finally` only passes
the value on, so a receiver with its own `then` goes on:

```js
var c = {};
c[Symbol.species] = 3;
var p = { then: function () { return 5; }, constructor: c };
Promise.prototype.finally.call(p, function () {}); // node: TypeError; here: 5
```

Measured 2026-12-23 on a5d2dd89b0 (PR 8584), found in the review of issue 8684.

## Direction

Test IsConstructor once in `speciesConstructor` and drop the tests its callers repeat.
