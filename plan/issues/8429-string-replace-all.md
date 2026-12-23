---
id: 8429
title: "String.prototype.replaceAll on the Prepared path"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
feasibility: medium
reasoning_effort: medium
task_type: implementation
area: ir
language_feature: String.prototype.replaceAll
goal: ir-full-coverage
depends_on: [8424]
related: [7931, 8347, 8395, 8411]
assignee: "ttraenkler/claude-lead"
---

# #8429 -- String.prototype.replaceAll on the Prepared path

## Problem

On the Prepared path (standalone) `replaceAll` is no native String method: a call on a string is refused, one through a
value aborts.

## Implementation Plan

Measured 2026-12-22 on #8424's build (census, 2,286 RegExp-related files): 42 files stop at `replaceAll`, 41 of them
under `built-ins`. The figure counts the first message a file stops at.

Target structure:

- `dynamic-string-replace.ts` keeps what `replace` and `replaceAll` share: the dispatch on the search value (@@replace, a
  realm RegExp, a string search), with the method's name and its string search as parameters.
- `string-search-replace.ts` (new): the string search of both, moved out of the first file. `replace`'s first
  occurrence as it is, `replaceAll`'s loop, and one function for the callback's (match, position, string).
- `get-substitution.ts`: GetSubstitution takes a match without captures too, so `$` in the template needs no second
  expander.
- `is-regexp.ts`: "a RegExp whose flags lack `g` is the TypeError" moves here from `regexp-match-all.ts`; both methods
  ask it.

Duplicates removed: the callback call of a string search, the `g` check. Not done: `replace` with a string search keeps
its named abort for a `$` template, since the expander would grow every program with such a `replace`.

Criteria: programs without `replaceAll` keep their bytes; probes agree with node or abort by name; no file loses its
pass; no function or file over budget.

## Result

Census (`prepared-census.mts --harness real --jobs 2`), 2026-12-22, on efac1622eb, which holds this change and #8431:
527 files (`replaceAll`, `replace`, `split`, `matchAll`, their RegExp methods, `staging/sm/RegExp` and `String`). Each
has an earlier result in this stack's censuses.

- No file that passed before fails now (377 of 377).
- Of the 42 files that stopped at `replaceAll`, 20 pass. The rest:

| Files | Cause |
| --- | --- |
| 11 | a method read as a value off a string primitive (`''.replaceAll.call(...)`), refused for every String method |
| 4 | `RegExp.prototype` and a Symbol it does not own (#8426) |
| 2 | a class with a rest parameter |
| 2 | a function replacement with a rest parameter |
| 3 | duplicate named groups, `IsHTMLDDA`, a dynamic value that flows into `void` |

- `replace` with a string search and a `$` template still aborts by name.
- A Proxy as the search value or the replacement aborts by name, as in `replace`.
- Eleven programs without `replaceAll`, one of them with `replace`, are identical by hash to 60cdf2004b.
  Not every such program is: the review found one that hands `Symbol` on and shrinks by 472 bytes.
- No official test262 runner run.
