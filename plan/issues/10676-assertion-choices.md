---
id: 10676
title: Evaluate indexed lookaheads before saving a choice
status: done
completed: 2026-12-31
created: 2026-12-31
updated: 2026-12-31
priority: high
horizon: s
feasibility: high
task_type: performance
area: compiler
goal: performance
related: [10038, 10355, 10636]
assignee: ttraenkler/codex-astra-assertion-choices
---

## Implementation Plan

A choice may start with a forward lookahead for which the compiler has
proved that the assertion cannot write captures. Evaluate that condition
before saving the alternative. An excluded start decides it immediately.
For any other character run the full assertion once. Respect negation and
charge the same steps. Keep the existing path if either proof is absent.

Share the index probe and the recursive assertion call with ordinary
matching. Use the existing instruction builder for anchors and dispatch.
Separate scanning repeated units from selecting an alternative. Keep the
frame layout and reuse scratch locals.

## Acceptance

- No new pattern scan, opcode or table. Reduce hand-written instruction
  lists and keep a single implementation of the start-set test.
- Check nested choices, negative and reverse assertions, Unicode,
  nullable alternatives, capture restoration and budget exhaustion.
- Compare complete application runs with all three outputs from the
  same IR. Keep the reference answers and report timing variation.

## Verification

- Checked nested alternatives and captures, both polarities and directions,
  Unicode and end of input. The original implementation took a further
  dispatch for a provably excluded start on both Wasm targets.
- All targets matched the reference checksum for 2,464 combinations and
  preserved the existing budget exception on a separate long input.
- Two focused loops improved in all 72 pairs across the three targets.
  The paired median reductions ranged from 12.8% to 25%.
- In 16 paired runs of a full renderer, warm medians changed from 302 to
  301 ms natively, 401 to 401 ms with linear memory and 446.5 to 444.5 ms
  with WasmGC. On a parser control the differences were at most 1 ms in
  the other direction. The application results are close to parity.
