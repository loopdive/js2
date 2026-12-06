---
id: 7885
title: "Prepared class-member units fail like function units: abort body, not build CE"
status: ready
created: 2026-12-06
updated: 2026-12-06
priority: medium
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7838
assignee: ttraenkler/L7711
related: [7840, 7844]
---

# Prepared class-member units fail like function units: abort body, not build CE

Found by the adversarial code review of #7844 step A (PR #7918, finding 3, 2026-12-06). Rebutted there as not a
regression (project-lead allocation, 2026-12-06).

## Problem

On the standalone Prepared path, a from-ast refusal inside a plain function becomes an abort body: the program
compiles, and only that function traps when it runs. The same refusal inside a class member (constructor or method) is
a compile error for the whole program. Seen on 2026-12-06 at `7e496f6461`:

- `class C { m() { return t\`x\`; } }` gives "unsupported expression kind TaggedTemplateExpression in C_m";
- an object-literal method inside a member gives "closure must have a return type annotation (C_m)".

#7840 and #7844 refuse a few member shapes at select (`super`, a non-simple parameter list, `arguments` beyond
`.length`, direct `eval`). Growing that hand-written list to cover every from-ast refusal is not a fix.

## Implementation Plan

- **Measure first.** On current main, list the class rows (the 4,538 class rows and the other `class` files) whose
  verdict is a build CE raised inside a class member unit, grouped by refusal label. Record the date and head.
- **Module:** the class-member unit producer (`src/ir/function-declaration-values.ts`, the `SourceCallableUnit`
  trampoline shared with function declarations). Route a member unit's from-ast refusal through the same abort-body
  fallback a function unit takes. Do not add a class-specific copy of that fallback.
- **Reuses:** the function unit's abort-body path. **Removes:** any member refusal at select that the abort body then
  makes redundant. Keep only the refusals that select must make, which are those whose failure is not local to the
  member body.
- **Also here, after #7891, #7821, #7839 and #7879 land:** fold the three local `EQ_HEAP = -19` copies onto
  `EQ_HEAP_TYPE` (`src/runtime/wasmgc/values/prototype-receiver-bodies.ts`). The copies are in
  `object-same-value-body.ts`, `primitive-layouts.ts` and `object-key-bodies.ts`.
- **gc output:** byte-identical (gc A/B on the sample corpus), plus `check:prepared-bytes`.
- **Acceptance:**
  - a class member with a from-ast refusal compiles to an abort body, as a function does;
  - pass → not-pass is 0 on the class lists;
  - acorn M1/M2 stay green;
  - code quality: one fallback path shared by function and member units, and no new select refusal.
