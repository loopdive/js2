---
id: 9993
title: "Use the ordinary call TypeError wording for dynamic source calls"
status: done
created: 2026-12-27
sprint: current
priority: high
reasoning_effort: medium
horizon: s
feasibility: medium
task_type: bugfix
area: ir
goal: npm-library-support
related: [9760, 3518]
---

# Use the ordinary call TypeError wording for dynamic source calls

An invalid call throws a TypeError. The text is implementation-defined.
The source IR and the common invocation dispatcher currently describe the
same situation differently. The original [React class test](https://github.com/facebook/react/blob/eaf3e95ca92be7a23d3c9cc8ffd6f199a40be401/packages/react/src/__tests__/ReactES6Class-test.js#L67-L94)
checks the wording of an error delivered through the page.

## Implementation Plan

Use one message selector in `src/backend/wasmgc/resources/native-invocation.ts`
for the literal plan in `src/backend/wasmgc/program/native-string-values.ts`,
the reservation check and the emitted failure path. The three sites
must agree. Reuse the same constant as the ordinary call in
`src/ir/functions/function-object-lowering.ts` through the existing
`src/shared/contracts/dynamic-call-helpers.ts` contract.

Dynamic callees use the ordinary call wording. A stored library and
every consumer build the same whole runtime. For this runtime even an
empty consumer must reserve the same dispatchers with the same literal
as the library. Standalone accessor-only packs retain their existing
literal inventory. No second lookup of a property, duplication of the
selector or relaxation of the image compatibility check is acceptable.
Preserve the error class, receiver and order of effects.

Verify missing methods, computed calls, a non-function, a working call and
argument evaluation after a getter on both standalone targets. Exercise
the actual pinned React package and its unmodified tests separately.

## Verification on be71ba27777f with this change

Across six targeted suites 225/225 tests passed, including method reads, computed keys, non-callables and getter/argument order on standalone WasmGC and linear memory. Type checking passed.

The unmodified React 19.2.6 suite at eaf3e95ca92be7a23d3c9cc8ffd6f199a40be401 registered 259 tests across 18 files. 238 passed on the native reference and all 238 passed on standalone Wasm, including the missing render function in ReactES6Class-test.js. The 21 native failures remain outside the score. Both programs validated (31,810,339 bytes total). The [earlier CI measurement](https://github.com/loopdive/js2/actions/runs/52056040554/job/160958085367) was 237/238 on a different revision.

## Merge group regression and review

The [library check](https://github.com/loopdive/js2/actions/runs/52068363151/job/160997173939#step:14:437)
rejected different bodies for the same stored dispatcher. A complete runtime
can serve a consumer with no source calls, even an empty one. Select the
same text for that runtime regardless of the local inventory. Keep the
accessor-only pack unchanged. The review also called for a shared constant,
a receiver-sensitive positive case and a bad call in a stored library.

With main at 05c131c29b9b the six suites again passed 225/225, and all
22 stored-library tests passed, including the empty consumer and a caught
invalid call on both backends. The React score above predates this merge.
