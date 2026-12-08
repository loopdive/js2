---
id: 7805
title: "Guard the ASCII token transition in Prepared standalone"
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
related: [7352, 7759, 7796, 7802]
sprint: current
---

# Guard the ASCII token transition in Prepared standalone

Acorn reads its cursor and source string again between the live whitespace scanner and token selection. The new Prepared region carries one checked ASCII code through that suffix.

## Implementation plan

- Select the original terminal source sequence with the closed module, method and ASCII predicate checks shared by the cursor scanner. Lower that plan after the preceding source effects.
- Use the existing WasmGC scanner and checked ordinary data access. Read the current context, location and language options, source closure identities, cursor and input. Commit the writable start field only after all guards succeed.
- Continue through the original source suffix on any miss. Resolve the residual method after the fast write with the existing method call lowering. Keep EOF, context overrides, callbacks, Unicode and observable property semantics.
- Give the typed bitmap and operands one source of truth in the runtime contract. Keep the existing paths for other call sites and compare unchanged host/direct artifacts.

## Verification

- Warm unchanged Acorn 8.16.0 self-parse on the local compiler composition took 48.64 and 50.31 ms, with 50.27 and 51.50 ms controls. Over 120 paired blocks per order, elapsed time fell 3.06% and 2.14%. Native V8 took 3.26 and 3.27 ms. Deno was 2.66% faster in one order and unchanged in the other.
- The counted source build entered the region 41,889 times on Acorn and 5,133 times on Deno. The independent single-module diagnostic saved 2.80–3.20% on Acorn and 2.31–2.54% on Deno.
- Raw and O4 matched 23 exact AST cases, Deno and all Acorn token labels and spans plus EOF. The focused fixture checks 26 cases, including accessor effects, replaced methods, live cursor updates, Unicode and observable return values. Its WAT checks both the call and the guarded body.
- The standalone feature is layered on the four ordinary data copies. The local timing composition additionally includes guarded trivia and dense switch work; those changes remain outside the PR. Type, boundary, size and compatibility checks are separate from timing.
