---
id: 7867
title: "Runtime-eval provider omits src/interp/call-helpers.ts: a missing name throws \"intrinsicErrorConstructor is not defined\""
status: ready
created: 2026-12-06
updated: 2026-12-06
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: runtime
goal: ir-full-coverage
sprint: current
related: [2928, 7864]
---

# #7867 — The interpreter provider is missing `call-helpers.ts`

## Problem

Under the native interpreter provider, `eval("missingDirectEvalName")` throws a `ReferenceError` with the message
"intrinsicErrorConstructor is not defined" instead of "missingDirectEvalName is not defined". This was measured
2026-12-06 at main `a4ad900ac` with the #7864 probe.

**Cause.**
- `envLookup` in `src/interp/loop.ts` calls `intrinsicErrorConstructor(name)` after the scope chain misses.
- 0a89e9480b moved that helper, together with `constructValue` and `describe`, into `src/interp/call-helpers.ts`.
- `buildRuntimeEvalProviderSource` (`scripts/runtime-eval-provider.mjs`) concatenates the interpreter from
  `INTERP_FILES`, and that list has no `call-helpers.ts`, so inside the self-compiled provider the three names are
  unbound. Probed paths:
  - an unresolvable identifier (`try { nope } catch (e) { e.message }`) gives "intrinsicErrorConstructor is not
    defined": broken;
  - `typeof ReferenceError` gives `"function"`: works;
  - `new Error('x').message` gives `"x"`: works. These presumably resolve through other bindings before reaching the
    helpers.
  - Whether the `constructValue` / `describe` call sites have a reachable broken path is not established.

## Implementation Plan

- **Fix.** Add `"call-helpers.ts"` to `INTERP_FILES`, before `loop.ts`. It has only `import type`, which
  `stripModuleSyntax` drops. Check that the provider still self-compiles and its canary passes
  (`node scripts/build-runtime-eval-provider.mjs`).
- **Guard against the next omission.** In `tests/issue-2928*` (which share `INTERP_FILES`), assert that every relative
  value import of an `INTERP_FILES` member is itself in `INTERP_FILES` or is `import type`. That turns this class of
  bug into a unit-test failure.
- **Tests on the provider, all three skipping without a cached provider the way #7864 does:**
  - `eval("missingName")` gives a `ReferenceError` whose message names `missingName`;
  - `try { nope } catch (e) { e instanceof ReferenceError }` inside eval is `true`;
  - a row for each `constructValue` / `describe` call site in `loop.ts` that the fix makes reachable.
- **Yield.** Test262 standalone runtime-eval rows that assert a `ReferenceError` message, or that depend on the
  unresolvable-name path, should move.
  Measure them with the full provider (`TEST262_FULL_RUNTIME_EVAL=1`); no number has been taken yet.

Acceptance:
- the three rows pass;
- the import-closure guard fails on main's `INTERP_FILES`;
- the provider canary is green.
