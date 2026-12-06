---
id: 7812
title: "Certify string own-key misses on the native RegExp prototype"
status: done
completed: 2026-12-05
created: 2026-12-05
updated: 2026-12-05
priority: high
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7739
depends_on: [7807]
---

# RegExp.prototype string own-key inventory

## Implementation Plan

Use the realm catalog's method and accessor names plus the Annex B method
`compile` to enumerate the initial string properties in ECMA-262 §22.2.6
and B.2.4. Reserve these literals only in a realm that holds RegExp.prototype.
The existing stored-property lookup and parent traversal from #7807 remain
the owners of user mutations and inheritance.

Only accept a miss for a native string carrier on the actual RegExp prototype.
Existing unresolved names, symbol keys and unrelated partial builtins keep
their guarded paths. Enumeration needs actual descriptors and uses its
existing guard. Keep these tests outside the ordinary-object lookup path.

## Verification

Against the signed #7807 implementation at `a2dcb9093f52`, the preselected
11-file ES5 Test262 set improved from 2 to 10 passes. Each pass executed the
standalone WasmGC IR module in both variants. Six Object descriptor cases and
two RegExp cases recovered. Both previously passing controls passed, and the
unsupported RegExp.prototype.toString case retained its named runtime failure.

Native checks matched Node on all 15 initial own string names, including
Annex B `compile`, inherited and own getters, receiver identity, deletion of
the original `source` getter, and redefinition. The same boxed Symbol returned
an own-property miss on Object.prototype and the named guard on RegExp.prototype.
The inventory follows [ECMA-262 §22.2.6](https://262.ecma-international.org/16.0/index.html#sec-properties-of-the-regexp-prototype-object)
and [Annex B](https://262.ecma-international.org/16.0/index.html#sec-regexp.prototype.compile).

All 14 inputs, including the pinned Acorn 8.16.0 source, produced byte-identical
valid Wasm in each compatibility lane (default JS host, direct JS host, direct
standalone). This comparison covers 42 artifact pairs.
