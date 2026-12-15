---
id: 8012
title: "Preserve the lifted function at closure allocation for compact record planning"
status: in-progress
created: 2026-12-15
updated: 2026-12-15
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7791, 7983, 8002, 8011]
assignee: "ttraenkler/codex"
---

# Preserve the lifted function at closure allocation for compact record planning

## Evidence

On 15 December 2026, a scratch extension of the existing guarded method path to source constructors converted 41,131 of 41,132 calls to direct entries in the complete Acorn 8.16.0 self-parse. It simultaneously disabled 41,095 compact allocations. A private tag moved the function reference one instruction away from the position expected by the compact planner. This increased bytes allocated per parse from 11.42 MB to 24.84 MB. Preserving the closure origin restored all 41,095 compact allocations while retaining all 41,131 direct calls. The experiment is based on [the integer consumer branch](https://github.com/loopdive/js2/pull/8092), `bb45ddc9e151`. The current main for this change is `9dc213c3bab7`. This issue addresses the producer fact and its two consumers. The experimental constructor dispatch itself remains separate.

## Implementation Plan

1. The existing `src/ir/lower-generic.ts` path resolves the lifted entry and passes it to `emitClosureNew`. Represent that fact once on the physical allocation in `src/wasm/model/instructions.ts` and `src/ir/backend/wasmgc-emitter.ts`, together with the existing optional candidate. This is compiler metadata only.
2. Keep method specialization gated on an actual candidate in `src/backend/wasmgc/program/invocation-context-plan.ts` and `src/backend/wasmgc/program/guarded-prototype-methods.ts`. Preserve the same ABI and identity checks. In `src/backend/wasmgc/program/compact-record-sites.ts` use the existing reaching definition of the stored value. Remove the positional search for the function reference and saved local. No new whole-program walk, runtime field or JavaScript assumption. Retain conservative rejection of ambiguous writes and the small constructor test.
3. In `tests/issue-8012-prepared-closure-origin.test.ts`, check tagged and untagged closure allocations, missing or ambiguous definitions and unrelated stores. Run the existing guarded-method, compact-record and explicit invocation suites. Compare standalone Acorn binaries, host bytes and targeted test262 with the unmodified parent. Require the exact control artifact when the separate constructor consumer is absent and the compact combined artifact with that consumer present. Count emitted code and full warm time separately from the retained heap. Review the pass for coupling and unnecessary representation changes.
