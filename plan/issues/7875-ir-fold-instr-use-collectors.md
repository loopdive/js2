---
id: 7875
title: "Fold the three hand-written IR instruction use collectors into one"
status: ready
sprint: Backlog
created: 2026-12-06
updated: 2026-12-06
priority: low
feasibility: medium
reasoning_effort: medium
task_type: refactor
area: ir
goal: ir-full-coverage
assignee: "ttraenkler/L7704"
related: [7850]
---

# Fold the three hand-written IR instruction use collectors into one

Found by the adversarial review of #7850 (B2a, 2026-12-06). Adding the two IR kinds `gen.start`/`gen.yield` needed a
new arm in each of three functions that answer the same question, "which values does this instruction read":

| Function | File (main `1f130249`) |
|---|---|
| `directUses` (exported) | `src/ir/core/nodes.ts:2378` |
| `collectIrUses` | `src/ir/lower-generic.ts:3966` |
| `collectUses` | `src/ir/runtime/verify.ts:1452` |

Line numbers are on main `e327ab41`.

Every new IR kind pays this three times, and the copies can drift.

## Implementation Plan

To be detailed when picked up (measure first):
- Diff the three switches arm by arm. Record every arm where they disagree, with the reason, if there is one.
- Keep the shared walk `core/nodes.ts` already has: `collectUses(instr, { deep })` (`nodes.ts:2588`), which wraps
  `directUses` and adds the deep arm interiors. Core is the layer both other callers may import. The other two call
  it, plus any layer-specific extra uses they truly need, with the reason recorded.
- **Removes:** two copies of the per-kind use switch.
- **Acceptance:**
  - `check:prepared-bytes` identical; gc `byte-diff-corpus --corpus sample` identical;
  - IR verifier behaviour unchanged on the existing tests;
  - LOC shrinks in `lower-generic.ts` and `runtime/verify.ts`;
  - code quality: one exhaustive per-kind use switch.
