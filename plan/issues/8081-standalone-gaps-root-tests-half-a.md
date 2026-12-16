---
id: 8081
title: "Standalone gaps found by the slice-2 retarget of root tests (half A)"
status: ready
created: 2026-12-16
updated: 2026-12-16
priority: medium
horizon: m
feasibility: medium
task_type: bugfix
area: runtime, compiler
language_feature: compiler-internals
goal: architecture
sprint: current
parent: 8057
related: [8077]
---

# Standalone gaps found by the slice-2 retarget of root tests (half A)

Found by [#8077](8077-standalone-tests-half-a.md): these root tests passed on
the gc target and fail on standalone. Each case is kept and marked
`it.fails` with a `(#8081)` note; fixing a gap means turning its `it.fails`
back into `it`. Measured 2026-12-16, main `2ef14b46`, Node 22.

| gap | cases |
|---|---|
| A `Promise<string>` export result settles with an opaque object: the value adapter (`wrapCompiledExports`) turns the native string into an empty object before JS sees it, so the text bridge cannot read it | `issue-1313` ×7, `issue-1999` "captured string += inside an async function appends" |
| A thrown TypeError reaches JS without its message (`Cannot convert object to primitive value`) | `issue-1253` AC1a / AC1b / AC1c |
| A thrown error reaches JS without its SyntaxError / RangeError class (`BigInt("abc")`, `BigInt(1.5)`) | `issue-1644-sliceb` ×2 |
| A rejection reason thrown after resume reaches JS without its message | `issue-2967-engine-convergence` "a wasm-side throw AFTER resume settles the reason…" |
| `String(new Error({ toString: undefined, valueOf: undefined }).message)` does not throw TypeError (§7.1.1.1 step 6) | `issue-3481-cause2-error-message-tostring` ×1 |

## Implementation Plan

Not started. The first row is a value-adapter question (marshal a settled
native string like a `string` result); the next three are about how a
standalone exception is rendered at the boundary (class and message);
the last is a ToPrimitive semantic gap. Split into child issues when picked
up.
