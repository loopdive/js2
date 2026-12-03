---
id: 7706
title: "typeof of an undeclared name refused next to a literal eval/Function site (regression from PR #7707)"
status: done
created: 2026-12-03
updated: 2026-12-03
completed: 2026-12-03
priority: high
feasibility: easy
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7354
related: [7487, 7705, 7707]
---

# Literal dynamic-code sites hide no global write

## Problem

Since PR #7707 (merge 67bd1bc0, `codex/prepared-unresolvable-reads`, 2026-12-02), a Prepared program with a literal
`Function` (#7487) or `eval` (#7363) site refuses `typeof` of a name nothing declares:
`Function("return 1")(); typeof anonymous` gives `ir/from-ast: identifier "anonymous" is not in scope in
<module-init>`; node answers `"undefined"`. Two rows of tests/issue-7487-prepared-literal-function.test.ts went red.

Cause (confirmed by instrumenting `builtinGlobalFacts().absent` in `src/ir/builtin-global-binding.ts`): every other
condition holds; `sourceMayWriteBindingUnseen` is true because `prototypeUse` marks any `Function`/`eval` reference
as dynamic code (`dynamicCode: boolean`). A literal site's text, however, is itself a source of the program
(`<function:N>.js`, `<eval:N>.js`), and the walk scans that source like any other, so the site runs no code the
program does not hold. The synthesized declaration is `__js2wasm_dynamic_function_<N>`; the name `anonymous` is
not involved.

Context for the PR #7707 author: the stricter `absent` rule is right for unseen dynamic code; this change keeps it
and exempts only the receipt's closed sites.

## Implementation Plan

- `src/shared/intrinsic-prototype-writes.ts`: `PrototypeUse.dynamicCode: boolean` becomes
  `dynamicCodeReferences: ts.Expression[]` (`sourceRunsDynamicCode` = non-empty, unchanged for its callers).
  `sourceMayWriteBindingUnseen(file, name, closedSites = ∅)` ignores a reference in `closedSites`.
- `src/ir/builtin-global-binding.ts`: `absent` and `absentProgramGlobal` take `closedSites`.
- `src/ir/literal-dynamic-code.ts` (owner of the receipt): `LiteralDynamicCodeSites` (the receipt's `evalCalls` and
  `functionSites`, one alias for the three spellings), `NO_LITERAL_DYNAMIC_CODE`, and `literalDynamicCodeCallees`.
- `src/ir/source-dynamic-contracts.ts`: the `literalFunctionSites: boolean` option becomes `literalCode` (default
  none), from which both the old boolean and the closed callees derive. `src/ir/program-source.ts` passes the receipt.
- Reuse: the receipt (`verifyLiteralDynamicCodeSources`) is the one proof that a site's text is a program source;
  no second predicate. No new module.

Acceptance: the two #7487 `anonymous` rows pass; a new test pins Function and eval sites and the non-literal case
(`Function(p)` still refuses); Prepared byte identity unchanged.

## Result

- tests/issue-7706-literal-site-absent-global.test.ts: 4/4 pass; 3/4 fail on the base (the non-literal row passes on
  both).
- issue-7487, prepared-unresolvable-reads, issue-7354-t2, issue-7354-g1: only the stale rows #7705 updates still fail.
- `npx tsx scripts/prepared-byte-identity.mts` on base d61e7403 and head: 804/804 lines identical.

## Review

Fresh-context adversarial review (2026-12-03): no blocker; no counterexample where an exempted site, or the function
it creates, writes a global the scanned sources do not show (tried `this.x`, `this[k]`, `return this` escapes, a
`Function`/`eval` reached inside a site's text, `f.constructor`, sites in functions, parenthesized callees, a
non-pristine `Function`). Fixed: the callee set and a `LiteralDynamicCodeSites` alias moved to the receipt's module;
`literalCode` defaults to no sites (no `?.`/`??`); `closedSites` is optional (no per-call allocation); the two-argument
call in tests/prepared-unresolvable-reads.test.ts passes the set; one over-long comment wrapped.
