---
id: 7715
title: "Prepared path: RegExp.prototype.exec returns the match array (acorn M1 first run-time stop)"
status: done
created: 2026-12-03
updated: 2026-12-03
completed: 2026-12-03
priority: high
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7684
depends_on: [7369, 7689]
related: [7684, 7369, 7689, 7699]
# 2026-12-03: resumed 03:27Z on the lead's call; Session B's local exec (#7526, 02:49Z) is still unpushed.
---

# #7715 — `RegExp.prototype.exec` on the Prepared path

Stacked on PR #7722 (`codex/7369-prepared-regexp-literals`, head `39fba09e`: realm RegExp object and
`RegExp.prototype.test`) and PR #7733 (`claude/inspiring-gates-0vbz2g-7689`, head `1967f8d3`: a literal is a value in
every position), both merged into this branch over `origin/main` `7bea8b74`. It goes to the queue only after both land.

## Status (2026-12-03 03:27Z)

Resumed in parallel by the lead. Codex Session B reported on coordination PR #7526 at 02:49Z that it has
`RegExp.prototype.exec` working locally, but it has not pushed it after three requests. This implementation follows
the shape Session B described there: brand check, ToString of the subject before reading `lastIndex`, lowering to
`js.object.regexp-exec`, and a result materializer next to the `.test` path. Whichever lands second folds into the
other.

## Problem

Measured 2026-12-03 on this branch (base above), standalone, strict Prepared entry (`.tmp/run.mts`, not committed).

1. With a function value in the program, `re.exec(s)` compiles and **traps** at run time in
   `__realm_builtin_caller` ("call through a value of a built-in the realm cannot call"): `RegExp.prototype.exec` is an
   `unavailable` catalog row, so the dispatcher's built-in arm has no rung for it.
   ```js
   var re = /a+/g; var g = function (s) { return s; };
   function f(input) { re.lastIndex = 0; var m = re.exec(input); return m === null ? -1 : m.index; }
   if (f(g("xaa")) !== 1) throw new Error("bad");
   ```
2. Without a function value (`f("xaa")`), `f` becomes an abort body:
   `js.closure.call:1 in a program that creates no function value has no Prepared intrinsic`.
3. acorn (`tests/dogfood/setup-acorn.mjs`, script form) calls `.exec(` at 10 sites, 8 of them
   `skipWhiteSpace.exec(this.input)` (a global literal, `lastIndex` written first; reads `[0].length`, `.index`) and
   `literal.exec(...)` (reads `match[1]`, `match[2]`, one of them unmatched → `undefined`). The integration lane reports
   `new Parser(opts, "let x = 1")` traps at the first of them (`strictDirective`). On this branch alone acorn still stops
   earlier, at compile (`unknown class "RegExp"`, #7699's lane), so the acorn check runs on the integration tree.

## Implementation Plan

`exec` is the sibling of #7722's `test`: same catalog row shape, same rung registration, same realm entry shape. It is
simpler than `test` at the IR level, because `RegExp.prototype.exec` is RegExpBuiltinExec directly (no user-`exec`
lookup): RequireInternalSlot([[RegExpMatcher]]) → TypeError, then ToString(S), ToLength(lastIndex), match.

### Target structure

| Concern | Module | Change |
| --- | --- | --- |
| Catalog | `src/runtime/contracts/native-realm-catalog.ts` | `REGEXP_EXEC_METHOD` joins `NATIVE_MEMBERS["RegExp.prototype"]`; the exec row becomes `native`. |
| IR rung | `src/ir/program/dynamic-regexp-test.ts` → renamed `dynamic-regexp-methods.ts` | New `regexpExec(b, call, result)` next to `regexpTest`. The lastIndex read + ToNumber that `builtinMatch` does becomes one helper both use; the receiver kind/brand chain (`builtinFallback`'s object → `js.object.is-regexp` → TypeError) is parameterised by the matcher arm and reused, not copied. |
| Registration | `src/ir/program/dynamic-prototype-methods.ts` | One more `identityRung(REGEXP_EXEC_ID, regexpExec, …)` in the same `holdsFamily(program, "regexp")` entry as `test`. |
| Realm callable | `src/ir/runtime/ordinary-object-callables.ts`, `src/ir/runtime/contracts/manifest.ts`, `src/ir/program/native-realm-requirements.ts`, `src/backend/wasmgc/resources/native-source-objects.ts` | `js.object.regexp-exec(receiver, subject, lastIndex: f64) → externref` (the match array or `null`), declared beside `js.object.regexp-match`; its requirement also holds the Array family (the result is an Array exotic object). |
| Realm body | `src/runtime/wasmgc/values/regexp-test-body.ts` (→ `regexp-builtin-exec-body.ts`) | `emitRegExpBuiltinTest` splits into the shared match core (slot count, flags, lastIndex read/write, VM search, leaves `matched` + `captures`) and two tails: test returns `matched`; exec builds the array. No second copy of the core. |
| Realm wiring | `src/backend/wasmgc/resources/native-realm-regexp.ts`, `src/backend/wasmgc/program/native-realm.ts` | `reserveNativeRealmRegExpMatch` reserves `__realm_regexp_exec` beside `__realm_regexp_match` when the feature is used, filled from the same operands plus the realm arrays (`create`, `define`) and `defineData`. |

Exec result (RegExpBuiltinExec step 16 onward): on miss, `lastIndex = 0` when g/y and return `null`; on hit, write
`lastIndex = end` when g/y, then an Array with element *i* = substring of the capture pair *i* (or `undefined` when the
slot is -1), `index` = match start, `input` = the ToString'd subject, via the realm's ArrayCreate and data defines. A
substring is a native string view over the flat subject's data (offset/length), not a copy, if the layout allows it;
otherwise the realm's existing substring body. `groups` (named groups) is out of scope: acorn uses none; a pattern
with named groups keeps trapping (refuse, not a wrong answer) — the realm literal table already knows the group names
or not; if not, the realm call is refused at select for such literals.

Not in scope: `String.prototype.match/replace/split` with a RegExp, `exec` on a `new RegExp` (#7699 supplies the
object; the same realm call serves it once that lands), `groups`, `d` flag indices.

### Shared with lane L7689 (#7699)

#7699 builds run-time RegExp objects; it must produce the same realm `$RegExpObject` carrier (matcher field 6) so
`__realm_regexp_exec` serves it unchanged. No second VM entry: both use `reserveNativeStaticRegExpVm`'s `search`.

### Byte identity

- Ordinary pipeline / gc: unchanged (no shared code on that path changes behaviour).
- `check:prepared-bytes`: changes only for programs whose realm holds the RegExp family (one more dispatcher rung and,
  where `exec` is used, the exec body). The PR lists the changed rows.

### Acceptance

- Both repros above and an acorn-shaped one (`skipWhiteSpace` global literal, `lastIndex` set, `[0].length`, `.index`;
  a two-alternative capture literal with one unmatched group read as `undefined`; a miss returning `null` and resetting
  `lastIndex`; a non-RegExp receiver throwing TypeError) agree with node via `tests/helpers/prepared-node-agreement.ts`,
  in `tests/issue-7715-prepared-regexp-exec.test.ts`.
- `new Parser({}, "let x = 1")` constructs without a trap on the integration tree (#7733 + #7722 + this).
- Gates per CLAUDE.md, gc bytes unchanged, prepared-bytes changes limited as above.
- **Code quality:** the match core exists once (realm) and the receiver/brand chain once (IR); `regexpExec` has the
  same shape as `regexpTest`; no new file over budget; no function over budget without a grant the review accepts.

## Result

Measured 2026-12-03 on this branch (`l7715-impl` over `8f23de82`), standalone, strict Prepared entry.

### What changed

| Concern | Module | Change |
| --- | --- | --- |
| Catalog | `src/runtime/contracts/native-realm-catalog.ts` | `REGEXP_EXEC_METHOD` joins `NATIVE_MEMBERS["RegExp.prototype"]`: the exec row is `native`. |
| IR rung | `src/ir/program/dynamic-regexp-test.ts` | `regexpExec` beside `regexpTest`. Shared: `requireRegExp` (object kind, `js.object.is-regexp`, else TypeError), `subjectString` (ToString of the argument) and `builtinExec` (lastIndex [[Get]] + ToNumber, then the realm contract). `test` keeps its RegExpExec shape; its built-in fallback is `requireRegExp` + `builtinTest`. |
| Registration | `src/ir/program/dynamic-prototype-methods.ts` | `identityRung(REGEXP_EXEC_ID, regexpExec, …)` next to the test rung under `holdsFamily(program, "regexp")`, withheld where `ProgramObjects.regexpUnbuiltMatchParts` (`holdsRegExpExec`). |
| Unbuilt match parts | `src/ir/source-plain-objects.ts`, `src/ir/program/dynamic-value-kinds.ts` | `regexpUnbuiltMatchParts`: some literal's pattern matches `(?<` not followed by `=`/`!` (conservative), or its flags hold `d`. Such a program holds no exec rung (`holdsRegExpExec`), so its exec call is the existing refusal (top level: a compile refusal; in a function: an abort body; through the dispatcher: the realm caller's trap), never a wrong `groups` or a missing `indices`. Where `holdsRegExpExec` and the source spells `exec`, the walk also adds the Array family, so the IR holds what the realm holds (`m.join` has its rung). |
| Realm callable | `ordinary-object-callables.ts`, `contracts/manifest.ts` (also `REGEXP_MATCH_CONTRACTS`, the match/exec pair the requirement sets share), `native-realm-requirements.ts`, `native-source-objects.ts`, `native-string-values.ts`, `native-realm.ts` | `js.object.regexp-exec(receiver, subject, lastIndex: f64) -> externref`. It is in the RegExp family's contracts and in the Array family's (`ARRAY_CREATING`, which also drives the pinned Array.prototype), raises RangeError like `regexp-match` (`RANGE_ERROR_FEATURES`), and makes the realm reserve the array index-key formatter. |
| Match core | `src/runtime/wasmgc/values/regexp-test-body.ts` | `emitRegExpBuiltinExec` returns `{ matched, captures }`; the dead `releaseCaptures` hook is gone. |
| Materializer | `src/runtime/wasmgc/values/realm-regexp-result.ts` (new) | `null` on a miss; else ArrayCreate(nGroups), element i the view `(end - start, offset + start, data)` over the flat subject (no copy) or `undefined` for slot -1, then `index`, `input`, `groups: undefined`, all through `createArrayDataProperty` (`realm-array-bodies.ts`, now shared with own-names). |
| Realm wiring | `src/backend/wasmgc/resources/native-realm-regexp.ts` | `reserveNativeRealmRegExpMatch` reserves `__realm_regexp_match` only where `test` is used and `__realm_regexp_exec` only where `exec` is; both bodies come from one `builtinExecBody(tail)`. |

How `.test` avoided the "program with no function value" abort: a site call `o.m(…)` is answered by the rungs named `m`
(`dynamicPrototypeMethodCall`). With an `exec` rung the call no longer falls to `js.closure.call`.

### Repro results

| Program | Before | After |
| --- | --- | --- |
| `exec0.js` (no function value) | abort body `f`, TRAP | no abort body, RETURNED |
| `exec1.js` (function value) | TRAP in `__realm_builtin_caller` | RETURNED |

`tests/issue-7715-prepared-regexp-exec.test.ts` (4 tests) passes: both repros, the acorn shapes, a miss, sticky,
non-global lastIndex, an unmatched group, `index`/`input`/`groups` own and enumerable, `Array.isArray`, a non-RegExp
object receiver's TypeError, ToString once, and `.test` with and without a user `exec`. In
`tests/issue-7364-prepared-named-refusals.test.ts` the case that pinned `/a/.exec` as refused now pins the named-group
refusal (`/(?<y>a)/.exec("a")`, same refusal text), and a second case pins the `d` flag's (`/a(b)/d.exec("ab")`). The
agreement test also covers `m.join("/")`.
`tests/issue-7369-native-regexp-vm.test.ts` and `tests/issue-7689-prepared-regexp-values.test.ts`: 16/16 pass.

### Byte identity

- `check:prepared-bytes`: 804 rows, identical to the base (no proving program uses `.test` or `.exec`).
- `.test` on the strict Prepared entry, base `8f23de82` vs this branch: a literal receiver (53,892 bytes) and a
  non-RegExp receiver through the built-in fallback (58,110 bytes) are byte-identical, so the fallback's new shape
  (`requireRegExp`) costs nothing. A program with a user `exec` override grows 55,120 → 55,387 bytes: it spells `exec`,
  so the walk now holds the Array family (with that one line disabled it is identical again). The added Array
  resources change no answer.
- Ordinary pipeline, `byte-diff-corpus --corpus sample`: IDENTICAL against the base worktree (2,744 compiles: 2,222 identical binaries, 522 failing
  identically on both, 0 differ; test262 sample at stride 20 from a shallow test262 checkout, plus the examples on
  default and wasi).

### Left open

- The rename to `dynamic-regexp.ts` / `regexp-builtin-exec-body.ts` is a follow-up once #7722 and this PR have both
  landed (renaming a layer entry #7722 adds would trip the compiler-boundaries ratchet).
- `m[0].length` traps: a dynamic string's `length` is refused in `dynamic-member-access.ts`
  (`stringOwnKey`, "its own length and index properties"), independent of exec. The acorn test reads `m[0]` instead.
- `RegExp.prototype.exec.call(…)` needs the `RegExp` identifier (#7699's lane) and `exec` in `BUILTIN_RUNG_NAMES`
  (a call through a value); `test` is not there either. The TypeError test uses `Object.create(/a/).exec("a")`.
- `groups` for named groups and the `d` flag's `indices` (both refused).
- #7699 must feed the same unbuilt-match-parts flag (or the realm exec must refuse such a matcher) before new RegExp
  objects reach exec.
- #7722 matcher bug (shared by `.test`, not fixed here): `/./gu` with `lastIndex = 1` on `"😀x"` answers index 2 /
  lastIndex 3, where node answers 0 / 2.
