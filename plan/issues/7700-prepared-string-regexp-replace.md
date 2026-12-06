---
id: 7700
title: "Prepared IR path: String.prototype.replace / split / match with a RegExp (acorn M1)"
status: done
completed: 2026-12-03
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

## Status: slice 1 done (2026-12-03, lane L7700o); split and match are later slices

Session B (Codex) first asked us to hold this slice (03:26Z), then released it on #7526 at
[06:23:50Z](https://github.com/loopdive/js2/pull/7526): "please take the narrow #7700 `replace(<RegExp>, <string>)`
slice ... I release the hold on the replace slice; your lane can publish it independently". Its local lowering
(`src/ir/program/dynamic-string-replace.ts`) is not reachable from this lane; we asked for it on #7526 and lift it, with
credit, if it arrives before publication.

**Base.** Main (`658d7dbd`) has no Prepared RegExp support. This branch stacks on #7715 (`claude/inspiring-gates-0vbz2g-7715`,
`80a96fe6`), which carries #7722 and #7733, merged with main. It goes to the queue only after those land.

**Measured 2026-12-03 on that merged tree:** `function n(str){ return str.replace(/_/g, ""); }` compiles and traps at
run time (`RuntimeError: unreachable`, the Prepared abort), acorn's INT tree 7 stops at the same site
(`stringToNumber`, abort site 1639).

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
4. **Reuse**: the VM search, captures, flag fields and lastIndex access come from `emitRegExpBuiltinExec`
   (`src/runtime/wasmgc/values/regexp-test-body.ts`, shared by `test` and #7715's `exec`). Replace is a third tail of
   `reserveNativeRealmRegExpMatch`'s `builtinExecBody` family (`src/backend/wasmgc/resources/native-realm-regexp.ts`),
   its body in a sibling of `realm-regexp-result.ts`, and a third row of `REGEXP_MATCH_CONTRACTS`. On the IR side it
   reuses `requireRegExp`, `subjectString` and `builtinExec` of `dynamic-regexp-test.ts`, not copies.

**Known gap, stated:** the IR reads `ToNumber(lastIndex)` before the realm call, as `test`/`exec` do. For a global
RegExp the spec sets `lastIndex` to 0 without reading it, so a program whose `lastIndex` holds an object with
`valueOf` (or a Symbol) observes one extra conversion. Acorn never does this.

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

## Result — slice 1 (2026-12-03, branch `claude/inspiring-gates-0vbz2g-7700-impl`)

**What was built, by module.**

| Module | Change |
| --- | --- |
| `src/runtime/contracts/native-realm-catalog.ts` | `"replace"` in `NATIVE_STRING_PROTOTYPE_ALGORITHMS`; `js.object.regexp-replace` the third row of `REGEXP_MATCH_CONTRACTS` (so the RangeError, RegExp-family and VM-demand sets follow it, as for `exec`). |
| `src/ir/program/builtin-method-algorithms.ts` | `replace`: `stringMethodReceiver` (RequireObjectCoercible) around `regexpReplace`, in its siblings' shape (+6 lines). |
| `src/ir/program/dynamic-prototype-methods.ts` | `replace` in `STRING_ALGORITHMS`: a row, no new dispatch path. |
| `src/ir/program/dynamic-regexp-test.ts` | `regexpReplace`. Shared, not copied: `requireRegExp` now brands any value with a caller's failure arm (`requireReceiverRegExp` keeps the TypeError for `test`/`exec`); `subjectString` became `stringArgument` (ToString of any optional value); `execDispatch` is the one `identityTest(REGEXP_EXEC_ID)` guard, used by `test` and `replace`; `builtinExec` passes `replace`'s template as a fourth operand. |
| `src/runtime/wasmgc/values/realm-regexp-replace.ts` (new) | The realm body: the search loop around the shared core, GetSubstitution, AdvanceStringIndex, the growable output. |
| `src/backend/wasmgc/resources/native-realm-regexp.ts` | `__realm_regexp_replace`, reserved only where the contract is used. `builtinExecBody` now hands its tail the core's instructions (`core`) instead of emitting them first, so `replace` can place them in a loop; `test`/`exec` place them first, as before. |
| `native-source-objects.ts`, `native-realm.ts`, `ordinary-object-callables.ts`, `contracts/manifest.ts` | The contract's row, use flag, declaration and provider id, beside `regexp-exec`'s. |
| `src/runtime/contracts/regexp-bytecode.ts` | `RE_FLAG_U` / `RE_FLAG_V` moved here from `regexp-compiler/bytecode.ts` (re-exported there), so the runtime can test fullUnicode without importing the compiler. |

**Deviations from the plan.**

- Contract operand order is `(regexp, subject, lastIndex f64, replacement)`, not `(…, replacement, lastIndex)`: the
  shared prologue then reads the subject and `lastIndex` from the same parameters for all three contracts.
- The output is not built with `js.object.string-buffer`: that buffer has a fixed, known length. The realm body keeps
  one growable UTF-16 array (doubling, `array.copy` per segment) and wraps it as a flat string at the end.
- `$n` / `$nn` are implemented (from the VM's capture slots, ES2023 GetSubstitution, including `$0`, `$00` and the
  two-digit fallback), not aborted.
- `$<`: the realm leaves it literal, which is right only where namedCaptures is undefined. So `replace` in a program
  whose literals may name a group (`ProgramObjects.regexpUnbuiltMatchParts`, the flag that withholds `exec`) is the
  named run-time abort.
- Global search: the IR passes 0 as the start (review round 1, below) instead of writing `lastIndex` first. Each
  RegExpBuiltinExec in the loop writes it (a non-writable `lastIndex` still throws TypeError on the first search), and
  the final miss leaves 0.

**Run-time aborts (named, `String.prototype.replace …`):** a search value that is not a RegExp (or a program that holds
no RegExp), a function replacement, a RegExp with an own property besides `lastIndex`, a RegExp whose `exec` the
program replaced, a program whose literals may name a group.

A side effect on the Prepared path: `"abc".replace("b", "x")` used to refuse the whole program (`not in slice 4`). It
now compiles, and that call aborts at run time under the first name. Both outcomes are a fail, so no verdict moves to
a fail. The ordinary pipeline's typed literal replace (`__str_replace`) is untouched.

**Known gaps, stated.**

- `exec` is read once per call, not once per search, so an accessor `exec` is called once.
- A RegExp with any own property besides `lastIndex` aborts, including keys that cannot change the answer
  (`re.foo = 1`). A deleted extra property still counts, because the check reads the object's insert count. This is
  conservative (an abort, never a wrong answer).
- A program reaches `RegExp.prototype` through `/x/.constructor.prototype`. Writing its `exec` takes the override
  arm of `execDispatch` today, which is the named abort "…through a RegExp whose exec the program replaced" (tested,
  review round 3). The other prototype keys still abort in the kernel. The flags are read from the matcher, and an
  own property on the instance is the `shadowed` abort.
- A Symbol in `lastIndex` cannot be tested here (`Symbol(…)` has no Prepared plan); with the round-1 change a
  global RegExp never converts it.

**Review round 1 (2026-12-03).**

| Item | Change |
| --- | --- |
| 1. Global `lastIndex` | New realm query `js.object.regexp-global(regexp) -> i32` (`__realm_regexp_global`, reserved only where used). For a global RegExp the IR skips Get and ToNumber of `lastIndex` and passes 0, so `lastIndex = {valueOf(){throw 1}}` now returns as in node (tested). |
| 2. Own flag properties | The same query answers `shadowed` (-1) where the object's own-property count is not 1, so an own `global` / `flags` / `unicode` / `sticky` / `unicodeSets` (or an own `exec`) is the named abort, not a silent wrong answer. Answers: `REGEXP_GLOBAL_ANSWER` in the catalog; count field: `ORDINARY_OBJECT_COUNT_FIELD`. |
| 5. AdvanceStringIndex | `buildAdvanceStringIndexInstrs` moved from `src/codegen/regexp-exec-protocol.ts` to `advanceStringIndexInstrs` in `src/runtime/wasmgc/values/regexp-test-body.ts`; codegen's three callers import it; the realm uses it. |
| 5. GetSubstitution fold | Filed as [#7747](7747-regexp-getsubstitution-fold.md) (id reserved by the lead, 2026-12-03; the allocator's open-PR scan could not run in this container): one GetSubstitution builder under `src/runtime/wasmgc/values/` serving `ensureRegexGetSubstitution` (`src/codegen/native-regex.ts`), `__str_getSubstitution` (`src/codegen/native-strings-rewrite.ts`) and `substitution` in `realm-regexp-replace.ts`, gc bytes unchanged. |
| 6. Shared scaffolds | `regExpFlagSet` exported from `regexp-test-body.ts`, used by the core, the replace body and the global query. `localGet` / `localSet` / `localTee` / `i32Const` / `ifEmpty` / `blockLoop` added once to `emit-idioms.ts`; `regexp-test-body.ts` and `realm-regexp-result.ts` dropped their local copies for them. |
| 7. | `LAST_INDEX_PARAM` names parameter 2 for the core's read and replace's `position`. |
| 8. | `builtinExec(b, instr, regexp, subject, contract, trailing, result)`, with `trailing` typed per contract (`TrailingOperands<C>`: `[template]` for replace, `[]` otherwise) and `realmMatch` for the call; no optional parameter, no `{...call, receiver}` spread. |
| 9. Rename | Not done: `dynamic-regexp-test.ts` is an entry of the active `ir-program` layer, and `check-compiler-boundaries --mode inventory` fails a renamed entry as `activation-demoted`. #7715 reverted the same rename for this reason. The header says so. |
| 10. Literal runs | A `$`-free run of the template is one segment, so a `$`-free template costs one append per match. |
| 11. | Doc comment of `reserveNativeRealmRegExpMatch` covers replace and the global query; G and fullUnicode are i32 locals set once. |
| 13. `landsInCarrier` | It runs only inside `legalizeSourceDynamicValues`, which returns at once unless `nativeDynamicLane(policy)` (wasmgc standalone native-dynamic lane), so default and wasi never reach it. Standalone was checked directly: `.tmp` programs with `replace` (RegExp, string, typed and `any` arguments) and with `split` / `matchAll` / a function replacer / `[Symbol.replace]` give identical bytes on base and head on the standalone, web and wasi targets. |

**Review round 2 (2026-12-03).** The reviewer found no correctness bug. Quality changes:

- `blockLoop` has one copy, in `emit-idioms.ts`. `codegen/statements/shared.ts` re-exports it, and `counterLoopInstrs`
  is built on it.
- `regExpFlagSet`, `advanceStringIndexInstrs` and `regExpGlobalBody` live in the new
  `src/runtime/wasmgc/values/regexp-shared-instrs.ts`. The codegen protocols import from there, and its bodies use the
  emit idioms.
- A note beside `REGEXP_GLOBAL_ANSWER` says the shadow check covers own properties only,
  and that a lane adding `setPrototypeOf` or `__proto__` must extend it.
- The insert and grow bodies read the count through `ORDINARY_OBJECT_COUNT_FIELD`.
- `realmMatch` is inlined.

Re-measured against base `06e47f57`: `check:prepared-bytes` has all 804 rows identical, and `byte-diff-corpus --corpus
sample` is IDENTICAL (2226 binaries, 0 differ). The standalone, web and wasi RegExp probes are byte-identical too.

**Review round 3, release (2026-12-03).**

- The `execDispatch` override arm is reachable, through `/x/.constructor.prototype.exec`. The test now has that row,
  run in a fresh node realm.
- `ProgramObjects.regexpUnbuiltMatchParts` is now the set of unbuilt parts (`groups`, `indices`). `exec` still needs
  it empty. `replace` aborts only for `groups`, so a program with a `d` literal now replaces (tested).
- `regExpGlobalBody` moved back to the realm side (`realm-regexp-replace.ts`); `regexp-shared-instrs.ts` keeps only
  what legacy codegen shares.
- `REGEXP_GLOBAL_ANSWER.notGlobal` is removed, since nothing read it.
- `segmentOf` reads its start operand once (count = b − (from − offset)), so it needs no clone.

Measured against the #7761 head `fa7f5686`: `check:prepared-bytes` is identical (804 rows). The #7700, #7715, #3518,
#7369, #7689 and #7364 tests all pass (7 + 55).

**Measured (2026-12-03, this branch).**

- The issue's repro returns. The literal receiver (`"a b".replace(/ /g, "|")`) compiles and returns. Before this
  change it refused the whole program: `method call .replace(...) on string not in slice 4`. The catalog row fixes it
  through `primitiveRealmStringMethodCall`.
- `tests/issue-7700-string-regexp-replace.test.ts`: 7 tests pass, all `agreesWithNode` where they return. They cover
  acorn's three replacements (function and literal receivers), non-global, `/x*/g`, the empty pattern under `u` across
  a surrogate pair, sticky, `gy`, no match, `lastIndex` after the call, `$$ $& $\` $'`, `$n`/`$nn`/`$0`/`$00`, literal
  `$`, ToString order, a missing replacement, a non-writable `lastIndex`, a global RegExp whose `lastIndex` throws on
  conversion (round 1), the undefined/null-receiver TypeError, and the aborts (an own `global`, an own `exec`, a
  function replacement, a string search value with and without a RegExp in the program, a named group).
- Sibling suites pass after round 1: #7715, #3518 and #7364 (39 tests), #7689 and #7369 (16 tests), and this file (7).
- `check:prepared-bytes`: all 804 rows are identical to the base (`06e47f57`). A program using `test` and `exec` compiles
  to identical bytes on base and head.
- Byte identity of the ordinary pipeline: `byte-diff-corpus --corpus sample` (base `06e47f57`, test262 at the
  submodule pin `b363f29d`) reports IDENTICAL: 2226 identical binaries, 0 rows differ, 0 crashes. The
  default target has 2212 compiled and 493 failing on both trees; wasi has 14 compiled and 12 failing on both.
- After round 1 (the codegen AdvanceStringIndex move included), both checks were re-run on the new head against the
  same base. `check:prepared-bytes`: all 804 rows identical. `byte-diff-corpus --corpus sample`: IDENTICAL, 2226
  binaries, 0 differ. The `test` + `exec` probe program is also identical.
- Not measured here: the acorn run (`wordsRegexp`, `stringToNumber`). The acorn package is not in this checkout; that
  measurement belongs to the integration lane.
- Not yet done: the adversarial review that the IR quality rule requires before release.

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
