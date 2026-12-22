---
id: 8610
title: "Array methods and Object.keys abort for a non-empty String receiver on the Prepared path"
status: ready
created: 2026-12-22
updated: 2026-12-22
priority: high
feasibility: medium
reasoning_effort: medium
horizon: s
sprint: Current
task_type: bugfix
area: ir
language_feature: strings
goal: ir-full-coverage
related: [7561, 7951, 8522]
---

# #8610 -- Array methods and Object.keys abort for a non-empty String receiver

## Problem

`Array.prototype.map.call("abc", f)`, `Object.keys("abc")` and an argument list that is a String object
(`f.apply(null, new String("ab"))`) end in the named abort "an own-property operation on a String object with a key that
may be an index". Only the empty string works. All go through one guard, `unlessStringObject`
(`src/ir/program/own-property-guards.ts`), which #7951 kept for operations that read stored entries alone.

test262, 76 files that hand a String to these built-ins, main fa8a250c62, 2026-12-22: 29 stop at this abort (`reduce` and
`reduceRight` 5 each, `every`, `filter`, `forEach`, `map`, `some` and `Object.keys` 3 each, `push` 1), all in the ES5
part of the suite. The other array methods with the same receiver step (`slice`, `join`, `at`, `flat`, `flatMap`) stop
there too; no file of the 76 shows it for them.

## Direction

#7951 gave the realm `stringVirtualOwn`, so [[Get]], HasProperty and the own keys already answer a String object's
indices. Check which guarded operations still read stored entries past it, and drop the guard for those that do not.
