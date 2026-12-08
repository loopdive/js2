---
id: 7811
title: "Complete a proved ASCII string scan at its terminator"
status: done
created: 2026-12-05
updated: 2026-12-08
completed: 2026-12-08
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
goal: ir-full-coverage
related: [7352, 7759, 7796, 7805]
sprint: current
---

# Complete a proved ASCII string scan at its terminator

Acorn reads each code unit of a quoted string through a general loop. On the pinned self-input, 709 of 732 reads scan plain ASCII. Those reads contain 14,731 code units. The new Prepared region uses a scalar cursor to reach the original closing delimiter.

## Implementation plan

- Match the original EOF check, character read, terminal break and pure continuation in the existing ASCII planner. Require a module-level owner and an unobserved character binding. Resolve the lexical predicate at the actual call site and verify its original lowered call.
- Use the existing WasmGC scanner and checked ordinary data access. Require the current writable position, native string and stock charCodeAt. Stop on any unsupported code unit. Commit the position only after finding the actual delimiter.
- Retain the entire original loop on a miss. Keep the original post-loop slice and finish call. Cover changed methods, observable reads and writes, escapes, Unicode, missing delimiters and shadowed predicates.

## Verification

- On the same resident Acorn 8.16.0 input, the compiler-generated O4 candidate took 50.31 / 50.70 ms. Its predecessor took 51.53 / 51.29 ms and V8 took 3.30 / 3.24 ms. The two 120-block paired changes were −2.03% and −1.33%.
- The same module with the native region toggled reduced paired elapsed by 2.17% and 1.73%. On Deno the separate artifacts changed by −1.47% and +1.53%. A counted raw build took the native arm 709 times on Acorn and 25 on Deno.
- Raw and O4 matched 23 exact AST cases, Deno and all 41,889 Acorn token labels and spans plus EOF. Both modes of the O4 diagnostic matched the ASTs. All 54 historical host/direct artifact pairs were byte-identical.
- The focused test covers 19 execution variants and lexical rejection cases. It requires the emitted call and body and observes a validation-only trap on an actual positive hit. Escape and accessor cases reach the original loop. Adversarial review identified lexical shadow cases, which are covered by the final source proof and regressions.
