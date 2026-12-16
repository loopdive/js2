---
id: 7888
title: "One shared eq heap constant and extern → eq cast in the WasmGC runtime"
status: ready
created: 2026-12-06
updated: 2026-12-06
priority: low
feasibility: easy
reasoning_effort: medium
horizon: s
sprint: current
goal: ir-full-coverage
assignee: ttraenkler/L7711
related: [7844, 7885]
---

# One shared `eq` heap constant and extern → `eq` cast in the WasmGC runtime

Found by the reviews of #7844 step A (PR #7918, 2026-12-06), split out per the project lead (2026-12-06).

## Problem

- **The constant.** #7844 exported `EQ_HEAP_TYPE` (`src/runtime/wasmgc/values/prototype-receiver-bodies.ts`, next to
  `I31_HEAP_TYPE`). The new site, `carrier-bag-read-bodies.ts` and `mixed-object-access-bodies.ts` already use it. As of
  2026-12-06, local `-19` copies remain in:
  - `object-same-value-body.ts`;
  - `primitive-layouts.ts`;
  - `object-key-bodies.ts`;
  - and others; RV counted 8 copies in all.
- **The cast.** `asEq` (`closure-invocation-bodies.ts`) and `identity` (`mixed-object-access-bodies.ts`) both write the
  same `any.convert_extern; ref.cast_null eq` pair.

## Implementation Plan

- **When:** after #7891, #7821, #7839 and #7879 land, because they edit the files that hold copies.
- **Module:** move `EQ_HEAP_TYPE` and one extern → `eq` cast helper to a runtime-layer home that every user can import.
  `prototype-receiver-bodies.ts` is a borrowed home. Re-find every copy with
  `grep -rn -- '-19\b' src/runtime src/backend` and fold each onto the constant. Fold `asEq` and `identity` onto the
  helper.
- **Reuses:** `EQ_HEAP_TYPE`. **Removes:** every local copy, and one of the two cast spellings.
- **gc output:** a pure refactor, so the gc A/B on the sample corpus must be IDENTICAL, and `check:prepared-bytes` must
  show no difference.
- **Acceptance:**
  - the grep finds no local `eq` heap constant;
  - one cast helper remains;
  - the gates pass with no grant.
