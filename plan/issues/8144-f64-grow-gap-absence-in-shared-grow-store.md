---
id: 8144
title: "Standalone: an f64 array grow gap reads as 0 instead of absent (shared grow-store helper)"
status: ready
sprint: Backlog
created: 2026-12-18
updated: 2026-12-18
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: codegen
es_edition: 5
language_feature: array
goal: standalone-gap
related: [7106, 4670, 4491, 2001]
origin: "Moved from GitHub issue #7643 (opened 2026-11-30 as the continuation of closed PR #6990). Re-measured on main 56ba4bef on 2026-12-18: still reproduces."
---

# #8144 — an f64 grow gap must stay absent

## Problem

Writing past the end of an f64 array through an `any` alias goes through the shared grow-store helper
`__vec_elem_set_<vecTypeIdx>`. That helper fills the gap with `0`, so the skipped indices read back as `0` and
count as present:

```ts
const a: number[] = [1.5];
const alias: any = a;
alias[3] = 2;
// expected: a[1] === undefined, !(1 in a), a.join() === "1.5,,,2"
```

The IR's own store past the length has the same gap:
`const a: number[] = [1]; a[3] = 3; return a[1] + 1;` must return `NaN` and returns `1`.

PR #6990 (branch `claude/vec-f64-grow-gap-fill`, closed unmerged) wrote a "present undefined" marker into the gap
when hole tracking was off. That is the wrong semantics: a gap is absent, not an own `undefined`. The fix must
preserve absence through indexed reads, `in` / `HasProperty`, and callback iteration.

#4670 records a related defect: the grow-gap marker also breaks when the receiver is spelled
`var a = []; a[0] = 0; a.length = 3`. Check that spelling here too, but keep #4670's concat residuals out of this
slice.

## Measurement (main `56ba4bef`, 2026-12-18, `--target standalone`)

Probe `.tmp/probe.ts` (the observers from #6990's test plus `in` and `reduce`). `1` means the answer matches Node.

| observer | legacy | IR |
|---|---|---|
| `a[1] === undefined` | 0 | 0 |
| `o[2] === undefined` | 0 | 0 |
| `typeof o[1] === "undefined"` | 0 | 0 |
| `(o[1] ?? 7) === 7` | 0 | 0 |
| `a.join() === "1.5,,,2"` | 0 | 0 |
| `JSON.stringify(a) === "[1.5,null,null,2]"` | 0 | 0 |
| `a.includes(undefined)` | 0 | 0 |
| `a.length === 4` | 1 | 1 |
| `a.indexOf(undefined) === -1` | 1 | 1 |
| `!(1 in o)` | 0 | 0 |
| `a.reduce((x, y) => x + y, 0) === 3.5` | 1 | 1 |
| IR direct read `a[1] + 1` is `NaN` | – | 0 (returns `1`) |

`reduce` passes only by accident (`1.5 + 0 + 0 + 2` is also `3.5`). The control below separates the two cases.

## Implementation Plan

Target structure (per the IR code-quality rule in `CLAUDE.md`):

- **Module.** The change lives in the shared grow-store body (`__vec_elem_set_*`) and in the f64 read boundary it
  feeds. No new helper: reuse the existing f64 absence encoding that the legacy inline store already uses for
  #4491 T8/T11, so the writer, the read boundary and the `HasProperty` path agree when the grow store is the first
  producer of an absent slot.
- **Shared body.** Keep one grow-store body for every caller (legacy via `__extern_set` / `__vec_dp_value`, and the
  IR). No per-caller fork, and no "present undefined" marker.
- **Quality criterion.** The diff removes the zero fill rather than adding a parallel path; review checks for a
  duplicated absence predicate.

Steps:

1. Locate the gap fill in the grow-store helper and the existing f64 absence representation it should use.
2. Make the fill write that representation. Confirm indexed reads, `in`, `join`, `JSON.stringify`, `includes`,
   `indexOf` and the callback HOFs (`forEach`, `reduce`, `some`, `every`, `filter`, `map`) skip or read it as absent.
3. Check the `var a = []; a[0] = 0; a.length = 3` receiver spelling from #4670.
4. Compare emitted bytes before and after for the affected modules, and confirm dense numeric arrays are unchanged
   (no extra work on the dense path).

## Acceptance

- A test `tests/issue-8144-f64-grow-gap.test.ts` with the original nine observers, `in`, and the IR direct-read
  check (`NaN`), on `--target standalone`, legacy and IR.
- A paired control: a sparse gap versus an explicit `undefined` element. Node gives `1 in a === false` and
  `reduce === 3.5` for the gap, and `1 in a === true` and `reduce` → `NaN` for explicit `undefined`.
- Dense numeric controls produce identical bytes or a justified, measured difference.
- No ES5 IR-path test262 regression (merge-queue gate).
