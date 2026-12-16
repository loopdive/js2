---
id: 7920
title: "Prepared path: String.prototype.match with a non-global RegExp (acorn octal escapes)"
status: done
created: 2026-12-08
updated: 2026-12-08
completed: 2026-12-08
priority: high
feasibility: high
reasoning_effort: medium
horizon: s
sprint: current
goal: acorn-dogfood
parent: 7684
related: [7700, 7783, 7826]
---

# String.prototype.match with a non-global RegExp on the Prepared path

## Problem (measured)

On main `56ef33b1` (2026-12-08), `pnpm run dogfood:acorn-prepared --corpus` and `--self-parse` end at the run-time
abort `__js_value_unsupported_at` before any check. Bisecting the corpus file by file (`.tmp` driver over
`acorn-prepared-walls.mjs`'s `census`) leaves two files: `escapes-unicode.js` and `regex.js`. The first fails on one
input, an octal escape (`'\102'`), which acorn reads with `input.substr(pos, 3).match(/^[0-7]+/)[0]`. The abort site
is "member read 'match' of a string needs String.prototype's properties": the String method table has no `match` row.

`regex.js` fails on named groups and `\p{…}` in `new RegExp(…)` (the run-time RegExp compiler), which is another
lane's and out of scope here.

## Implementation Plan

- `src/ir/program/dynamic-regexp-test.ts`: `regexpMatch`, the @@match of a realm RegExp, beside `regexpReplace` and in
  its shape. It reuses `requireRegExp`, `stringArgument`, `ownProtocol`, `flagsAnswer` and `builtinExec` with the
  existing `js.object.regexp-exec` contract (RegExpBuiltinExec from ToNumber(lastIndex)); no new realm callable.
- `src/ir/program/string-method-algorithms.ts`: one algorithm row `match`, next to `replace`.
- `src/runtime/contracts/native-realm-catalog.ts`: `match` in `NATIVE_STRING_PROTOTYPE_ALGORITHMS`, through the new
  `STRING_MATCH_METHOD` constant.
- `src/ir/source-plain-objects.ts`: a program that names `match` holds the Array family, as one that names `exec`
  does (`namesExec` becomes `namesMatchResult`), since the answer is `exec`'s realm Array (else `join` on it aborts).
- Out of scope, the named run-time abort: a global RegExp (the Array of all matches), a non-RegExp argument (#7783),
  an own property besides `lastIndex`, and a program whose literals may need groups or indices.
- Code-quality criterion: no new receiver check, ToString or protocol test outside the shared helpers.

## Result

- `tests/issue-7920-prepared-string-match.test.ts`: acorn's octal read, agreement with node (captures, a miss,
  sticky, `lastIndex`), the RequireObjectCoercible TypeError, and the four named aborts.
- `tests/issue-7700-string-regexp-replace.test.ts` still passes.
- With the change, `pnpm run dogfood:acorn-prepared --self-parse` on main `c19e34da` completes (91 s compile,
  3,108,509 bytes, 0 imports); `escapes-unicode.js` of the corpus completes. `regex.js` still aborts (see above).
