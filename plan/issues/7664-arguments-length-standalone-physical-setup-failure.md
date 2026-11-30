---
id: 7664
title: "Prepared path: `arguments.length` on standalone fails in physical setup instead of a named select refusal (after #7562)"
status: ready
sprint: Backlog
created: 2026-11-28
updated: 2026-11-28
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir, compiler
goal: ir-full-coverage
depends_on: []
related: [7562, 7354, 7350]
---

# #7664 — `arguments.length` on standalone fails in physical setup instead of a named refusal

## Problem

Reported by the #7350 B3e lane on 2026-11-28 while it re-pinned two root tests
(`tests/issue-7354-fa*`, `tests/issue-7354-p*`) to #7562's refusals.

On main after #7562 (`44630bf3f6`, "one scope-correct answer for a function's
own arguments object"), this program on `--target standalone`, Prepared path:

```js
function f(v) { return arguments.length }
```

stops in physical setup with "cannot be materialized". It does not stop at a
named refusal at select time.

**Reproduced on origin/main 662acb5364 (2026-11-28)**, by the docs reviewer of
PR #7605. The `compile` entry in src/test262/test262-prepared-entry.ts was
called with prepared-program-required, wasmgc, standalone and the test262
script options.

- The bare declaration fails with 2 gaps: "wasmgc:standalone physical setup
  cannot be materialized (2 gaps): intrinsic callable
  js.closure.arguments-length needs runtime function materialization; body f
  references intrinsic callable js.closure.arguments-length that the plan
  cannot reserve".
- With a call (`if (f(1) !== 1) throw 1;`) it fails with 4 gaps. The extra
  two come from `js.closure.publish-argc`, which `<module-init>` needs.

Stale pin on main: `tests/issue-7354-p-parameter-contracts.test.ts:174-175`
still expects "dyn.arguments_length has no Prepared intrinsic". Nothing
produces that text any more, so the row is likely red on main until the #7350
B3e re-pin (PR #7598) lands. This was not run.

Why this matters: the IR rule is "refuse at select, never claim then
withdraw". A unit that passes selection and fails in physical setup has been
claimed and then withdrawn.

## Acceptance

- Either the shape lowers and gives node's answer (1 for `f(1)`), or it is
  refused by name at select, with no physical-setup failure.
- A pin test covers `arguments.length` in a plain function on standalone.
