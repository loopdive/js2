---
id: 8431
title: "RegExp.prototype[Symbol.split] over a custom species, a changed RegExp and any object, on the Prepared path"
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
language_feature: RegExp.prototype[Symbol.split]
goal: ir-full-coverage
depends_on: [8429]
related: [8234, 8411]
assignee: "ttraenkler/claude-lead"
---

# #8431 -- RegExp.prototype[Symbol.split] beyond the default RegExp

## Problem

On the Prepared path (standalone) @@split runs the realm's private matcher or aborts: on a custom species, on a RegExp
with an own property or a changed prototype, and on an object that is no RegExp.

## Implementation Plan

Measured 2026-12-22 on #8424's build (census, 2,286 RegExp-related files): 31 files stop at one of these aborts, 30 in
@@split itself, one in `String.prototype.split`. The figure counts the first message a file stops at.

Target structure:

- `dynamic-regexp-split.ts` decides once whether the realm's matcher answers as the specification's steps do (default
  species, untouched RegExp, a limit whose conversion runs no program code); everything else takes the steps of
  §22.2.6.14. They reuse `regexpExecution`, `setLastIndex`, `fullUnicode`, `codePointWidth` and `appendAt`.
- `regexp-species.ts` (new): "construct a copy by the species" is one step for @@matchAll and @@split; it moves out of
  `regexp-match-all.ts`.
- The receiver check becomes the one all other RegExp methods use (`onObjectReceiver`).
- `uint32` joins the shared Number steps.

Criteria: programs that hold no @@split keep their bytes; probes agree with node or abort by name; no file loses its
pass; no function or file over budget.

## Result

Census (`prepared-census.mts --harness real --jobs 2`), 2026-12-22, on efac1622eb: 527 files (`replaceAll`, `replace`,
`split`, `matchAll`, their RegExp methods, `staging/sm/RegExp` and `String`), each with an earlier result.

- No file that passed before fails now (377 of 377).
- `"s".split(re, limit)` on a RegExp with an own property besides `lastIndex` aborts by name before the limit is
  converted. Main ran it and answered as node where the limit's `valueOf` removed that property, but wrongly where the
  property was `flags`.
- 29 of the 31 files pass, and `Symbol.split/toint32-limit-recompiles-source.js`. The two left: `split-deleted-flags.js`
  (`String.prototype.split` by a changed RegExp in a program without `Symbol.split`) and `split-trace.js` (a Proxy as the
  answer of `exec`). Both abort by name.
- **Size:** a program that holds a RegExp and can reach `Symbol.split` grows by about 50 KB (107,838 to 157,753, and
  111,462 to 161,160): constructing the copy needs the run-time pattern compiler, as `matchAll` does. Programs that
  cannot reach it, and one with `matchAll`, are identical by hash to 60cdf2004b.
- The answer of @@split now reserves the Array family; before, a method call on it aborted unless the program named
  another array.
- A species that makes a Proxy aborts by name.
- No official test262 runner run.

### Review of 2026-12-22 (at 862f6014b7: not met)

Two silent wrong answers of `"s".split(regexp)`, neither of which arose here. Both are fixed on the branch where they
arose: a changed `RegExp[Symbol.species]` (#8395) and a limit whose conversion calls `compile` (#8423).

- On this branch the species programs agree with node, and so does @@split with a limit that recompiles the RegExp.
- `"s".split(regexp, object)` in a program that spells `compile` but cannot reach `Symbol.split` aborts by name.
- The 50 KB are paid only where the program reads `Symbol.split` or `Symbol.species` or hands `Symbol` on. A program
  that calls `Symbol("a")` and has an own property `split` is 108,434 bytes; the review measured 158,946 for one before.
