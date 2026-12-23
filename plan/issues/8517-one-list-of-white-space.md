---
id: 8517
title: "One list of white space characters instead of five"
status: ready
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: low
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: runtime
language_feature: strings
es_edition: multi
goal: ir-full-coverage
related: [3899, 1963]
# Also related: 8494 (white space test with ASCII first), not in main yet.
origin: "Review of #8494, 2026-12-22"
---

# #8517 — One list of white space characters

## Problem

Which characters are WhiteSpace or LineTerminator (ECMA-262 §12.2 and §12.3) is written down five times:

| Place | Form | Used by |
|---|---|---|
| `src/runtime/wasmgc/values/string-number-grammar.ts`, `isWsBody` | instructions | conversion of text to a number, `trim` on the Prepared path |
| `src/stdlib/strings.ts`, `__sh_str_isWs` | TypeScript source | `trim` on the ordinary path, through `inlineWsTest` in `src/codegen/native-strings-ws.ts` |
| `src/regexp-compiler/parse.ts`, `SPACE` | ranges | `\s` in a literal |
| `src/runtime/wasmgc/values/regexp-pattern-compiler/parse.ts` | ranges | `\s` in a pattern built at run time |
| `src/codegen/native-strings-rewrite.ts`, `isHexEscapeChar` | single values | `RegExp.escape` |

All five name the same 25 characters today (the review of #8494 compared them on 2026-12-22). A new Unicode version would
have to be added five times.

## Implementation Plan

- One table of ranges in a pure module without instructions, sorted, neighbours joined. `src/regexp-compiler/parse.ts` has it
  in that form, so it moves from there.
- `isWsBody` builds its two halves, ASCII and the rest, from the table. So does the pattern compiler at run time.
- `inlineWsTest` with its table in TypeScript source goes, if `isWsBody` can take its place in
  `src/codegen/native-strings-ws.ts`: both ask for ASCII first and then for the rest. That changes output of the ordinary path,
  so `string/trim` is measured there before and after.
- `RegExp.escape` keeps its order of questions and takes the ranges from the table.

### Acceptance

- One list. `grep -rn "0x205f" src` finds it once, next to users that mean something else.
- All 65,536 characters give the same answer as JavaScript in `trim`, `Number`, `\s` and `RegExp.escape`.
- `string/trim` not slower on the ordinary and on the Prepared path.
