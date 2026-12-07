---
id: 7804
title: "Restore the typed getter-read premise of the 3518 native getter-result proofs"
status: ready
created: 2026-12-05
updated: 2026-12-05
priority: medium
feasibility: medium
reasoning_effort: high
horizon: m
sprint: current
goal: ir-full-coverage
parent: 3518
related: [7519, 7382, 7463, 7758]
---

# Typed getter-read premise for the native getter-result proofs

## Problem

`tests/issue-3518-native-getter-results.test.ts` and `-resource-join.test.ts` prove the native getter-result ABI
(boxing, boxer authority, forged provenance) on a typed Boolean getter read. Since #7519 (67f7a145) a
getter-bearing object literal is a dynamic value, and its flow into any typed context is the D1 refusal by name
(`refuseImplicitDynamicFlows`). No source shape reaches a typed getter read through the selector today. Shapes
tried on 1a5c3c3f (2026-12-05), each with `nativeBooleanBox: true`:

| # | Shape | Result |
|---|---|---|
| 1 | `const object: O = { get value() {…} }`, `interface O { readonly value: boolean }` | dynamic value flows into O (VariableDeclaration) |
| 2 | shape 1 with `run(): boolean` | same |
| 3 | `type O = { readonly value: boolean }` | same |
| 4 | `interface O { get value(): boolean }` | same |
| 5 | `{ … } satisfies O` | same (SatisfiesExpression) |
| 6 | unannotated literal, `get value(): boolean` | flows into boolean (ReturnStatement) |
| 7 | `class C { get value(): boolean {…} }`, `new C().value` | no body producer for class-instance-getter |
| 8 | typed parameter `function read(o: O): boolean` | ir/from-ast: unsupported type in Phase 1 (read) |
| 9 | typed factory `function make(): O` | unsupported type in Phase 1 (make) |

Until then the Boolean rows of both files, and the getter-invocation row "reports unsupported getter result
conversion" (#7813), are pinned (PR #7864): each asserts shape 1's refusal
(`typedBooleanGetter`, `tests/helpers/native-getter-invocation-fixture.ts`) and stops; the rows' bodies stay intact
and their titles say "pinned until #7804". Scope: the Boolean rows only. The callable rows are pinned at the
`js.object.init-function` fixture limit and belong to #7463.

## Implementation Plan

When `class-instance-getter` has a body producer (shape 7) or Phase 1 supports typed parameters (shape 8):

1. switch `booleanGetterSource` to that shape;
2. make `typedBooleanGetter` return `prepareGetterProgram(source, decoded, "./entry.ts", nativeBooleanBox)`;
3. drop the pin rows in resource-join (the `boolean`/`false` cases rejoin the setup stages).

Acceptance: every Boolean getter-result row of both files runs its full proof again; no `typedBooleanGetter` pin
is left, and the "pinned until #7804" titles are gone.
