---
id: 7884
title: "Prepared path: the legacy pass over an IR-claimed <module-init> fails the compile"
status: ready
created: 2026-12-06
updated: 2026-12-06
priority: medium
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
task_type: bug
area: ir, codegen
parent: 7354
related: [7883, 7882, 6708, 1472]
assignee: "ttraenkler/T-main-red"
origin: "2026-12-06 #7883: wrong-arity Math reaches the IR on the JS target and standalone but not on the Prepared path"
---

# Prepared path: the legacy pass over an IR-claimed `<module-init>` fails the compile

## Problem

On the Prepared path (`TEST262_COMPILER_PATH=ir`, standalone), `var out = String(Math.sin());` does not compile, even
with #7883's IR fix. The IR claims `<module-init>`; `irCompiledFuncs` lists it. But the direct-AST pass still compiles
the same body, and its error fails the whole compile.

Stack of the failing pass, captured 2026-12-06 with temporary instrumentation in `refuseStandaloneObjectImport`, since
removed:

```
ensureLateImport            src/codegen/expressions/late-imports.ts
compileReceiverMethodCall   src/codegen/expressions/call-receiver-method.ts  (the `__get_builtin` lookup)
compileCallExpression       src/codegen/expressions/calls.ts
compileExpressionInner      src/codegen/expressions.ts
compileExpression           src/codegen/shared.ts
compileStringConversionArgument  src/codegen/string-conversion-argument.ts
compileBoundIdentifierCall  src/codegen/expressions/call-identifier.ts
```

The legacy `Math` arm (`src/codegen/expressions/builtins.ts`) needs at least the method's argument count, so a call
with fewer arguments falls through to the dynamic `__get_builtin` lookup. Every native-first environment refuses that
lookup. A second symptom follows from the failed pass: once it errors, the `Math_sin` provider is never materialized,
and the IR body reports "intrinsic math.sin needs callable provider materialization".

On main `dc853e88`, top-level `Math.sin()` never compiled on the Prepared path either. This is not a regression of
#7883; the Prepared path is simply out of #7883's reach.

## Implementation Plan

The lead chose option (2): an error from the legacy pass over an IR-claimed body must not fail the compile. A
legacy-only workaround in `builtins.ts` is ruled out, because the direct-AST path is frozen and padding there would
hide the cause.

Steps:

1. **Measure first.** Run the Prepared census on the 9,029 ES5 files on main, and count the files whose only error
   comes from the legacy pass over a claimed body. Record the count before writing code.
2. **Find** where the Prepared front door runs the legacy pass over `<module-init>` and collects its errors. Then
   decide which of two fixes applies:
   - the pass is needed only for its side effects (provider materialization), so errors from claimed bodies are
     scoped to that body and dropped once the IR body replaces it; or
   - the pass is not needed for a claimed body at all, so it is skipped.
3. **Never hide** an error from a body the IR does not claim.

**Acceptance — correctness:**
- `var out = String(Math.sin());` and `Math.pow(2)` at top level on the Prepared path agree with node.
- No pass → not-pass on the ES5 edition.
- gc byte-diff `--corpus sample` IDENTICAL.
- `scripts/prepared-byte-identity.mts` identical, or changed only where a compile that used to fail now succeeds.
- acorn M1 and M2: 865 checks, 0 abort bodies.

**Acceptance — code quality:**
- one place decides whether a legacy-pass error counts;
- no legacy semantic edit.
