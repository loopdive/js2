---
id: 7893
title: "#7881 review follow-ups: test rows for the other leaking forms, trap vs provider error, wording"
status: done
completed: 2026-12-06
assignee: ttraenkler/T-main-red2
created: 2026-12-06
updated: 2026-12-06
priority: low
feasibility: easy
reasoning_effort: low
task_type: test
area: codegen
goal: ir-full-coverage
sprint: current
depends_on: [7881]
related: [7865]
---

# #7893 — Follow-ups from the #7881 review

## Problem

The fresh-context review of PR #7924 (#7881) approved it with four Low findings, which the lead routed here
(2026-12-06):

1. The Result section of #7881 says wasi bytes are identical. That holds for the sample corpus only: any standalone or
   wasi module that names `eval` emits its types in a different order, which shifts type indices. (The finding said the
   type was dropped; the review of PR #7928 measured it as reordered, with the same count and size.)
2. The comment on the skip (`src/codegen/extern-declarations.ts`) says "`%eval%` is the provider's", but wasi has no
   runtime-eval provider.
3. `tests/issue-7881.test.ts` has no rows for forms the review found leaking `env::eval` on main as well:
   `Function.prototype.call.call(eval, null, s)`, and `eval.call` inside a class method or closure.
4. The allowing-policy row counts a Wasm trap as "provider threw", and recompiles the `(0, eval)(s)` control once per
   row.

## Implementation Plan

Docs and tests only, plus one comment; no code path changes.

- `plan/issues/7881-eval-call-apply-env-import-bypasses-deny.md`: state the byte facts per target.
  - gc is identical, because the skip is gated on `hostFreeEnvironment`.
  - On wasi and standalone, a module that names `eval` emits the same types in a different order, while its imports
    and behaviour are unchanged.
  - Prepared is identical.
- `extern-declarations.ts`: the trailing comment says what holds on every host-free target: "never an env.eval host
  slot". The line count is unchanged.
- `tests/issue-7881.test.ts`:
  - add the three forms to `FORMS`, so each gets all four rows (links, deny, allow, no-provider);
  - move the allow rows into a `describe` that compiles the `(0, eval)(s)` control once;
  - classify a `WebAssembly.RuntimeError` as `trapped: …`, so a broken lowering cannot pass as a provider error.

Acceptance: the test passes 33/33, and the three new forms fail every per-form row on `daf83eec`. No size budget grows.

## Result

Done as planned.

- **Test:** `tests/issue-7881.test.ts` passes 33/33 (8 forms × 4 rows, plus the control). Against main `daf83eec`'s
  `extern-declarations.ts`, 32 rows fail and only the control passes.
- **Imports of the three new forms**, measured: on standalone they link only
  `js2wasm:runtime-eval::__runtime_indirect_eval`; gc keeps `env::eval`.

**Review of PR #7928 (`dde4a11c`): REQUEST-CHANGES**, one must-fix plus three Lows. All four are fixed:
- **Must-fix:** the type is reordered, not dropped, so #7881's byte text and item 1 above now say so.
- **Low:** the allow rows' comment says what they prove: neither denied nor a trap. The opaque error cannot tell the
  provider's refusal from an in-module `TypeError`; the link and deny rows prove the provider is reached.
- **Low:** each allow row compares with the literal `"provider threw"`, so a `-t`-filtered run still checks it.
- **Nit:** the skip's comment says why the slot is skipped (`env.eval would bypass dynamicCode`).

