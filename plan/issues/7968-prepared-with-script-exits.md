---
id: 7968
title: "Resolve literal writes and abrupt exits in Prepared object environments"
status: done
created: 2026-12-12
updated: 2026-12-12
completed: 2026-12-12
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
goal: ir-full-coverage
related: [4206, 7354, 7363]
sprint: current
loc-budget-allow:
  - src/ir/from-ast.ts
---

# Literal writes and abrupt exits in Prepared object environments

Several original Test262 scripts write a property through a sloppy `with` statement, leave the statement, then read the same name through the outer Script environment. Other originals throw a receiver property or cross the environment with a labelled break or continue. Preserve both environment selection and the completion as observable operations.

## Acceptance

- Resolve each name against the current object environment, including inherited properties, and then its enclosing environments. Preserve getter and setter effects, the receiver and its evaluation count.
- Use the existing Script global property and unresolvable reference operations when the binding proof permits. Preserve lexical, parameter, and catch bindings and the attributes of an existing global property.
- Execute the existing loop or label exit and surrounding finally. Refuse body shapes and potentially unscopable names outside the supported semantics.
- Compare the original Test262 source and harness across editions on pinned compilers, including strict reruns. Check compiled JS-host output and the Acorn standalone corpus.

The single added line in the statement dispatcher forwards a verified break or continue to the existing control-flow lowerer, which owns the current loop, labels, and finally regions.

## Implementation

The Prepared statement planner accepts literal writes to an identifier and a single throw, break, or continue. A thrown identifier uses the same lookup as a nested receiver. Every statement is inspected before lowering, including unreachable suffixes that could introduce lexical bindings. Each write resolves its reference before invoking a setter. Sloppy creation of an absent binding writes the global object only with the existing closed-Script proof. Script var initializers keep their declaration home.

After a Script leaves its object environment, an outer read may resolve a live global property assigned through `this`. The Script must itself contain the object environment, and the checker must resolve the read to the exact symbol for the proven property writes. The proof excludes nested activations, reads in object environments, and possible eval in the Script activation. Eval in a function activation cannot introduce a binding in the surrounding Script. The existing guard for potentially unscopable Array keys still applies.

## Verification on December 12, 2026

The paired Node 25.9.0 runs used main `5d8c3ba0aebf`, the original Test262 harness and corpus `b363f29d3c43`. Across 53,575 originals, 383 contained a parsed with statement in the assembled source or recognized dynamic source. Parsing constant strings added 29 conservative inputs. Both compilers ran all 412 files, including proposal files and applicable strict reruns.

| Original-file verdict | Base | Candidate |
| --- | ---: | ---: |
| Pass | 102 | 123 |
| Compile error | 280 | 259 |
| Runtime failure | 30 | 30 |

Exactly 21 compile errors became passes. Every other original kept its verdict. All 21 new passes have a verified standalone WasmGC execution receipt whose source SHA-256 equals the original harness assembly. Neither run had a timeout. An unresolved outer identifier or assignment became the first compile diagnostic for `with/12.10-0-7.js`, `with/12.10-2-4.js`, `with/12.10-2-5.js` and `String/S15.5.5.1_A4_T1.js`. All 30 runtime diagnostics matched.

Twenty gains belong to the official ES5 ledger. Under `test/language/statements/with/` they are `12.10-2-1` through `12.10-2-3`, `12.10-7-1`, `S12.10_A3.1_T1` through `T3`, `S12.10_A3.4_T1` through `T5`, `S12.10_A3.5_T1` through `T5`, and `S12.10_A3.6_T1` through `T3`, all with extension `.js`. The later-edition gain is `test/language/comments/hashbang/use-strict.js`. The nine A3.2 and A3.3 Script/constructor originals retain their baseline compilation refusal.

The regular JS-host compiler and its direct-codegen control each emitted 54 byte-identical before/after binaries for the 52-file pilot, the hashbang case and the literal Function case. The Acorn standalone module was byte-identical at 2,901,112 bytes (SHA-256 `fcff310e717422609c20fab1c1555583573b30113d891d6e0478b571896ab9f4`), with zero imports and zero marked abort bodies. Both source compiles and the O4 replay of their common module passed 23/23 AST comparisons and 2/2 API comparisons. The O4 module was 2,864,661 bytes.

The two adjacent legacy closure and dynamic-with suites had the same 13 passes and three failures on both builds. The failures concern a closure outcome count, the JS-host callback result and acceptance of a closure form. They are separate from the Prepared assignment and abrupt-completion tests.
