---
id: 7773
title: "Read and write the well-known iterator key in Prepared Modules"
status: done
created: 2026-12-04
updated: 2026-12-04
completed: 2026-12-04
priority: high
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
task_type: implementation
area: ir, compiler
goal: ir-full-coverage
parent: 7684
related: [7354, 7579, 7685]
---

# Well-known iterator keys in Prepared Modules

Acorn 8.16.0 installs its iterator on the parser prototype after testing
`typeof Symbol`. The unmodified ES2025 corpus entry and pinned source reached
`identifier "Symbol" is not in scope` on main 53b8df2169 with internal module
storage and the RegExp literal and constructor changes applied. This issue
covers the global test and property key in that initializer.

## Implementation Plan

- Prove the primordial binding in the standalone Prepared source resolver. Require
  Module code throughout, the existing pristine-global proof, and exclusion of
  dynamic code and global object aliases. A lexical binding takes its ordinary path.
- Keep the AST producer's dynamic member receiver and key helpers together in
  `src/ir/dynamic-member-keys.ts`. Emit a native iterator key only for a direct
  computed access. Preserve the existing admission guard for other Symbol protocols.
- Reuse the native Symbol pool and the existing object kernel for key identity,
  enumeration and access through prototypes. When an unmaterialized builtin iterator
  could answer the lookup, take the named runtime refusal. A function receiver
  uses the existing heterogeneous prototype step. Find the nearest own descriptor
  before a projected builtin and identify fixed or identity-only bags before lookup.
- Verify receiver identity, own and inherited keys, shadowing, global replacement,
  nullish receiver exceptions, and the absence of an unheld builtin descriptor.
  Preserve the size budgets and compare emitted bytes on unrelated compiler lanes.

- Code-quality acceptance (added in #7713's review, #7876): one predicate (`isolatedSymbolBinding`) decides
  the binding; the AST producer's receiver/key helpers live in one module (`dynamic-member-keys.ts`) and the
  read and write paths convert the receiver through one helper; the native key reuses the Symbol pool and the
  object kernel, with no second key or access path; budgets hold without a grant.

## Result

The exact Acorn compilation advanced to `getLineInfo` being read as a value
in the module initializer. The eight regression tests passed on Node 25.9.0.
Direct host, direct standalone and two unrelated Prepared modules emitted
byte-identical Wasm on main and this change. A Script using the Symbol global
preserved the same refusal. The compiler typecheck and IR fallback ratchet passed.
