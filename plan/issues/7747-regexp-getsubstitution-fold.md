---
id: 7747
title: "One GetSubstitution builder for the three RegExp/string replace paths"
status: backlog
sprint: backlog
created: 2026-12-03
updated: 2026-12-03
priority: low
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: refactor
area: runtime
goal: ir-full-coverage
depends_on: [7700]
related: [7700, 3901]
---

# #7747 — One GetSubstitution builder for the three replace paths

## Problem

Found by #7700's adversarial review (2026-12-03). ECMAScript GetSubstitution (`$$`, `$&`, `` $` ``, `$'`, `$n`,
`$nn`, `$<name>`) is now emitted by three separate Wasm builders:

| Copy | Where | Bound to |
| --- | --- | --- |
| `ensureRegexGetSubstitution` | `src/codegen/native-regex.ts` (with captures) | `CodegenContext` (legacy codegen) |
| `__str_getSubstitution` | `src/codegen/native-strings-rewrite.ts` (string search, `$`-free fast path from #3901) | `CodegenContext` |
| `substitution` | `src/runtime/wasmgc/values/realm-regexp-replace.ts` (#7700, the Prepared realm) | context-free runtime body |

The two codegen copies cannot be reused by the realm because they depend on `CodegenContext`, so #7700 added a third.

## Implementation Plan

- **Target module:** one context-free builder under `src/runtime/wasmgc/values/`, beside
  `regexp-shared-instrs.ts`, which already hosts `advanceStringIndexInstrs` for both codegen and the realm. Its
  operands are the subject, the match span, a capture accessor (absent for string search) and an output sink.
- **Reuse:** the realm's `substitution` (with its literal-run coalescing) is the starting point; the two codegen
  copies become thin callers that supply their locals and output.
- **Removes:** two of the three copies.
- **Code-quality acceptance:** one GetSubstitution body in the repo; no `CodegenContext` in the shared builder; no file
  or function over budget without a dated grant.
- **Byte identity:** gc and the ordinary pipeline must stay byte-identical (`byte-diff-corpus --corpus sample`),
  unless the issue states and measures why a change is better. In that case `check:prepared-bytes` changes only in
  programs that call `replace`.

## Acceptance

- The three call sites use the one builder.
- The existing replace tests (#7700, the legacy `replace` suites) pass.
- The byte-identity checks pass as above.
