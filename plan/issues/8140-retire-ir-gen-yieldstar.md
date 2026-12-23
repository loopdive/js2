---
id: 8140
title: "IR: retire the dead `gen.yieldStar` instruction and its host-buffer lowering"
status: backlog
assignee: ttraenkler/claude
created: 2026-12-18
updated: 2026-12-18
priority: low
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: ir
language_feature: generators
goal: ir-full-coverage
related: [8139, 7850]
---

# #8140 — retire `gen.yieldStar`

## Problem

`gen.yieldStar` (`core/dialect/js.ts` `IrInstrGenYieldStar`) drained a `yield*` operand into the retired host-buffer
generator (`__gen_yield_star`, `runtime/generator-support.ts`, the `gen.yieldStar` arm of `lower-generic.ts`, which
requires `func.generatorBufferSlot`). Nothing on main sets `generatorBufferSlot`, so its lowering was already
unreachable; since #8139 from-ast lowers `yield*` as a delegating `gen.yield` and nothing builds `gen.yieldStar` any
more (the builder's `emitGenYieldStar` is gone).

## Implementation Plan

Remove the instruction kind and every arm that names it (`core/nodes.ts` walkers, `effects.ts`, `verify.ts`
`TYPE_RULE_STATUS`, `inline-small.ts`, `prepared-component-dependencies.ts`, `select.ts`, `async-linear-prepare.ts`,
`lower-generic.ts`), the host-buffer support it used where nothing else does, and the pins that name it
(`tests/issue-1169f-7b.test.ts`, `tests/issue-4523-type-rule-coverage.test.ts`, …). The kind count drops by one, so
`scripts/ir-kind-neutrality-baseline.json` and `scripts/lib/check-canonical-ir-dialect.mjs` change: that needs the
baseline owner's approval. Before removing a codegen (`src/codegen/`) helper, check that the JS-host lane does not use
it: its output stays byte-identical.

Acceptance: no `gen.yieldStar` left under `src/ir/`; gc/standalone/wasi output byte-identical for programs with and
without `yield*`; the kind-neutrality and dialect checks pass with the lowered count.
