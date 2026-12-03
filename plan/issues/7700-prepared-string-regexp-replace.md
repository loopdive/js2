---
id: 7700
title: "Prepared IR path: String.prototype.replace / split / match with a RegExp (acorn M1)"
status: blocked
sprint: current
created: 2026-12-03
updated: 2026-12-03
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
depends_on: [7689]
related: [7684, 7369, 7689, 7693, 7694, 7699, 7698]
---

# #7700 — `replace` / `split` / `match` with a RegExp on the Prepared path

## Problem (measured)

Acorn (umbrella #7684) calls these methods at 8 sites (`tests/dogfood/.acorn/package/dist/acorn.mjs`, 2026-12-03).
**Every site takes a RegExp; none takes a string**, so a slice for the string-argument forms would fix nothing in
acorn.

| Form | Sites | Where | On M1's path |
| --- | --- | --- | --- |
| `s.replace(/re/g, "lit")` | 6 | l.279 `wordsRegexp` (`/ /g`, `"\|"`); l.3181 `parseLiteral` bigint raw, l.5886 `stringToNumber`, l.5895 `stringToBigInt` (`/_/g`, `""`); l.3317, l.3322 `parseTemplateElement` (`/\r\n?/g`, `"\n"`) | `wordsRegexp`: every parse (the Parser constructor builds `keywords` and the reserved-word sets). `stringToNumber`: INT's next stop. |
| `s.split(lineBreak)` | 1 | l.536 Parser constructor, only with `startPos` | no (that is `parseExpressionAt`) |
| `s.match(/^[0-7]+/)[0]` | 1 | l.6119 `readEscapedChar`, legacy octal escapes | corpus-dependent; needs the match-result array |

On #7733's head `1967f8d3`, which carries #7722's RegExp literals and native matcher:

- A dynamic receiver (`function n(str){ return str.replace(/_/g, ""); }`) compiles, and `n` becomes an abort body:
  `dynamic operation js.closure.call:2 in a program that creates no function value has no Prepared intrinsic`.
  `String.prototype.replace` is not a native algorithm (`NATIVE_STRING_PROTOTYPE_ALGORITHMS` = trim, indexOf,
  charCodeAt).
- A literal receiver refuses the whole program: `method call .replace(...) on string not in slice 4`.

`new RegExp(string)` (acorn l.42, l.43, l.243, l.279) is a separate wall, #7699 (lane L7689).

Coordination: Session B (Codex) was asked on #7526 (2026-12-03) whether its unpushed tree already serves these
forms. If it does, this plan is shelved.

## Status: shelved (2026-12-03)

Session B (Codex) answered on #7526 ([comment](https://github.com/loopdive/js2/pull/7526#issuecomment-7366566220),
03:26Z). Its staged acorn tree already has default-protocol RegExp `replace` (`js.object.regexp-replace-template`,
`src/ir/program/dynamic-string-replace.ts`), `split` with the module RegExp `lineBreak`, and the non-global `match`
result with captures, all on the required Prepared standalone path, sharing the native search VM. Session B asked
us to hold this slice while it integrates. No code was written here. The plan below is kept for reference, and as a
checklist to review Session B's PR against.

## Implementation Plan — slice 1: `replace(<RegExp>, <string>)`

Covers 6 of the 8 sites, including both on M1's path.

**Target structure**

1. **Catalog** (`src/runtime/contracts/native-realm-catalog.ts`): add `"replace"` to
   `NATIVE_STRING_PROTOTYPE_ALGORITHMS`. The method table, the receiver dispatch (`stringMethodReceiver`) and the
   held-prototype requirements already follow from that list, as they do for `indexOf`.
2. **IR algorithm**: `replace` sits next to its siblings `trim` / `indexOf` / `charCodeAt`, in the same shape. Because
   `builtin-method-algorithms.ts` is at 262 lines, the RegExp half goes in the existing RegExp module
   (`src/ir/program/dynamic-regexp-test.ts`, renamed `dynamic-regexp-methods.ts` if it then holds more than `test`).
   - RequireObjectCoercible(this), through `stringMethodReceiver`.
   - `searchValue` a realm RegExp (`js.object.is-regexp`) whose `exec` is the realm's own. This is the same
     `identityTest(REGEXP_EXEC_ID)` that `regexpTest` uses, so the two share one helper rather than a copy. Then:
     ToString(this), ToString(replaceValue), then the realm call below.
   - Every other `searchValue`, or an `exec` the program replaced: the run-time abort, named. String search,
     `Symbol.replace` and a user `exec` are out of this slice.
   - A function `replaceValue`: the run-time abort (acorn passes none).
3. **Realm contract** `js.object.regexp-replace(regexp, subject, replacement) -> string`: RegExpBuiltinExec's
   search loop on the existing native VM (`emitRegExpBuiltinTest`'s `search` call and captures), shaped as
   RegExp.prototype[@@replace] for the built-in exec.
   - `g` set: lastIndex starts at 0, the loop runs until no match, an empty match advances one code unit, and
     lastIndex ends at 0.
   - `g` not set: one match from lastIndex per RegExpBuiltinExec (0 unless `y`).
   - The output is built with the realm's string buffer (`js.object.string-buffer` / `-put`).
   - A `$` in the replacement: GetSubstitution's `$$`, `$&`, `` $` ``, `$'`; `$n` aborts in this slice. Acorn's
     replacements contain no `$`.
4. **Reuse**: the VM search, captures, flag fields and lastIndex access come from #7722's `emitRegExpBuiltinTest`.
   Its search prologue is split into a shared helper that both test and replace call, not copied.

**Invariant relied on, the same one `regexpTest` uses.** The realm's `RegExp.prototype` holds only `exec` and `test`.
A program write to any other key of it aborts in the kernel. So reading the flags from the matcher's internal field
equals `Get(rx, "flags")`. The implementation verifies this with a test.

**Out of slice 1** (later slices, each measured first):

- `split(RegExp)`, which needs an array result (#7694's representation);
- `match(RegExp)`, which needs the exec result array, also left out by #7722;
- string-search `replace`.

**Code-quality acceptance**

- One shared search prologue for test and replace.
- One `exec`-identity guard.
- `replace` is a row in the string algorithm table, not a new dispatch path.
- No file over its budget without a dated grant.

**Byte identity**: the ordinary pipeline and gc are not touched. `check:prepared-bytes` changes only where a program
calls `replace`.

## Acceptance

- `tests/issue-7700-string-regexp-replace.test.ts`, with `agreesWithNode`. Each of these, with a dynamic receiver
  and with a literal receiver:
  - acorn's three replacements verbatim;
  - non-global; empty match (`/x*/g`); sticky; `$$` / `$&`;
  - lastIndex after the call;
  - null receiver TypeError;
  - an overridden `exec` aborts.
- Acorn: `wordsRegexp` and `stringToNumber` no longer stop the run (integration lane).
- Gates, `check:prepared-bytes`, and `byte-diff-corpus --corpus sample` identical.
