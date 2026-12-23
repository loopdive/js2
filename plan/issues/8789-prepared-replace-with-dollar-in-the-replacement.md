---
id: 8789
title: "Prepared path: a string replace whose replacement holds a $ aborts"
status: ready
sprint: Backlog
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: s
complexity: S
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: strings
goal: ir-full-coverage
related: [7327, 7700, 7747, 7931]
---

# #8789 — `"abc".replace("b", "[$&]")` aborts on the Prepared path

## Problem

Measured on main cdd5dba6ca (2026-12-23), `standalone`, untyped module:

| Program | JavaScript | Prepared |
| --- | ---: | --- |
| `"abc".replace("b", "[$&]").length` | 5 | trap (`unreachable`) |
| `"abc".replace("b", "$$").length` | 3 | trap (`unreachable`) |
| `"abc".replace("b", "$1").length` | 4 | trap (`unreachable`) |
| `"abcb".replaceAll("b", "[$&]").length` | 8 | refused: `.replaceAll(...) on string` |
| `"abc".replace("b", "xy").length` | 4 | 4 |
| `"abc".replace(/b/, "[$&]").length`, with a RegExp | 5 | 5 |

#7931 built `replace` with a string search and left a replacement that holds a `$` as an abort at run time, where the search
matches (`special` in `src/ir/program/dynamic-string-replace.ts`). With a RegExp the same replacements work.

## Implementation Plan

- A string search has no captures, so the replacement knows five patterns: `$$`, `$&`, the text before the match, the text after
  it, and everything else, which stays as it is written (`$1` too).
- The expansion for a RegExp match exists on the Prepared path (#7700, #7747). The string search asks the same one with an empty
  list of captures. No second one.
- `replaceAll` with a string search is the same step in a loop over `StringIndexOf`; an empty search matches at every place.

### Acceptance

- The rows above answer what JavaScript answers, also with a replacement known only at run time, on both backends.
- A program whose replacement holds no `$` and is known at compile time keeps its bytes.
- Quality: one GetSubstitution for strings and RegExp.
