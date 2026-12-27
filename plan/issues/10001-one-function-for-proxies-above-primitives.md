---
id: 10001
title: "A read of a primitive asks for a proxy above its prototype in one shared function"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
related: [8541, 9723, 9748, 9757, 9942]
assignee: "ttraenkler/claude-large-bundles"
# 2026-12-27: `isForRareCase` is a field of `IrFunction`, which is declared there: one line and its comment.
loc-budget-allow:
  - src/ir/core/nodes.ts
---

# #10001 — A read of a primitive asks for a proxy above its prototype in one shared function

## Problem

Measured on 2026-12-27 with a bundle cut to 618 KB, Node 24, one run each: on `831b99785` it compiles in 244 s to
10.2 MB, on `eb07acfab` in 292 s to 11.9 MB. Bisecting with lodash (5.45 -> 5.61 MB) leads to #9757 / #9748.

A program can write `Object.setPrototypeOf(String.prototype, new Proxy(…))`. Since then every read of an unknown value
that may be a string, a number or a boolean asks in place for the prototype of `String.prototype`, for its kind and for the
own key. The question is in every program that names `Proxy` and `setPrototypeOf`, as most bundles do.

## Implementation Plan

- One shared function of the program, `__primitive_get` (`PRIMITIVE_GET_HELPER` beside its siblings in
  `src/ir/program/to-primitive-variants.ts`): [[Get]] on the realm object of a primitive, with the primitive as receiver.
  Its body, `sharedPrimitiveGet` in `src/ir/program/dynamic-member-reads.ts`, is `whereProxyAbove`, which the sites wrote
  before. It is no shared object operation: these ask first whether the object is a proxy, and an object with a proxy as
  prototype counts as one.
- `primitiveGet` calls it where a proxy may be above, and the realm's `js.object.get` elsewhere, as before. It loses its
  parameter for another ordinary read.
- `objectRead` is split: `realmLacks` names its test, `readOrAbort` the read of a key of Object.prototype that the realm
  lacks. `primitiveRead` asks both, and only those few names keep the question in place.
- The inliner copies functions of up to 10 operations anywhere, which would put this one back at every site. `isForRareCase`
  on a function keeps its calls where there are more than 20 (`MAX_RARE_CALLS`, the bound that exists for larger callees).
- Writes keep it in place: without it lodash is only 0.8 % smaller, and a refused write needs two different errors.

Acceptance: same bytes for programs without a proxy; the tests of proxies above built-in prototypes; the bundle.

## Result


Measured on 2026-12-27 against `29c49c2e4`, Node 24, one run each, one after the other:

| Program | before | after |
| --- | --- | --- |
| bundle cut to 618 KB, compile time | 351 s | 308 s |
| the same, size of the module | 11,279,266 bytes | 9,689,602 bytes |
| the same, peak memory | 7.6 GB | 7.9 GB |
| lodash, size | 3,469,242 bytes | 3,319,775 bytes |

- Acorn and the 805 programs of `scripts/prepared-byte-identity.mts` keep their bytes.
- Run time: 2 million reads of a member of `String.prototype` in a program with 24 such functions take 64 ms before and after
  (seven passes, two processes each).
- The tests of proxies agree with Node as before (20 files, 187 tests). The one failure, "aborts an index definition" of
  `issue-7561`, is on main too.
