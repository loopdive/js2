---
id: 7693
title: "Prepared path: a dynamic string's own length and index keys, and slice/charAt/lastIndexOf/substr/substring"
status: done
created: 2026-12-02
updated: 2026-12-03
completed: 2026-12-03
priority: high
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7684
related: [7684, 7689, 7694, 7354, 7352]
---

# A dynamic string's own properties and String.prototype methods on Prepared standalone

## Problem (measured)

Probe: `.tmp/p.mts` through `src/test262/test262-prepared-entry.ts`, `target: "standalone"`, on main `d93a7ae7`,
2026-12-02. Each program compares its answer with node's.

| program                                                 | main `d93a7ae7`                                                                         |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `function f(s){ return s.length }`                      | run-time abort `member read 'length' of a string needs its own length and index properties` |
| `var s = "abcdef"; s.length` (typed string)             | same abort                                                                              |
| `this.input.length - this.pos` in a prototype method    | same abort                                                                              |
| `function f(s){ return s[1] }`                          | run-time abort `member read '1' of a string needs its own length and index properties`      |
| `function f(s,i){ return s[i] }`                        | run-time abort `member read with a computed key of a string`                            |
| `s.slice(a,b)`, `s.charAt(i)`, `s.lastIndexOf(x)`, …    | run-time abort (dynamic receiver) or refusal `js.closure.call:2 … no Prepared intrinsic` (typed receiver) |
| `s.indexOf(x)`, `s.charCodeAt(i)`, `s.trim()`           | pass                                                                                    |

What acorn 8.16.0 (`tests/dogfood/.acorn/package/dist/acorn.mjs`) reads off a string, counted with `grep -o` on
2026-12-02: `.length` 78 (strings and arrays together), `.slice(` 39, `.indexOf(` 21 (strings and arrays), `.charAt(`
6, `input[…]` 5, `.lastIndexOf(` 1, `.substr(` 1. Every `.replace(` (6), `.split(` (1) and `.match(` (1) call in
acorn passes a RegExp: those are lane #7689's. No acorn call passes a string pattern to `replace` or `split`.

## Scope

In: a string primitive's own `length` and index keys on the dynamic lane (constant key and a computed number key),
and the String.prototype methods `slice`, `charAt`, `lastIndexOf`, `substr`, `substring`.

Out, filed as follow-ups in the result section when this lands:

- `replace` / `split` with a string pattern (not used by acorn; `split` answers an array, lane #7694).
- A computed key that is a string at run time on a string receiver (`s["length"]`, `s[k]` in a `for-in`).
- `hasOwnProperty`, `in` and `delete` of a string's own keys, and a String object's virtual index keys (#7350 B3c).

## Implementation Plan

### How the existing three methods are provided (the pattern to follow)

`trim`, `indexOf` and `charCodeAt` are one table, not three special cases:

1. `NATIVE_STRING_PROTOTYPE_ALGORITHMS` (`src/runtime/contracts/native-realm-catalog.ts`) names them; the catalog
   marks those members of `%String.prototype%` native.
2. A property access that spells one of the names makes the program hold `%String.prototype%`
   (`programObjects` in `src/ir/source-plain-objects.ts`), and routes a typed primitive receiver through the carrier
   call (`primitiveRealmStringMethodCall` in `src/ir/function-object-lowering.ts`).
3. The call tests the callee's identity against the realm's function object (`identityRung` in
   `src/ir/program/dynamic-prototype-methods.ts`, table `STRING_ALGORITHMS`) and runs the algorithm from
   `src/ir/program/builtin-method-algorithms.ts`: argument conversions in the IR (they can run program code), then
   one native realm callable (`js.object.string-*`, declared in `src/ir/runtime/ordinary-object-callables.ts` and
   `src/ir/runtime/contracts/manifest.ts`, body registered in `src/backend/wasmgc/resources/native-source-objects.ts`).
4. The native body is a pure builder in `src/runtime/wasmgc/values/string-*-body.ts` that legacy codegen
   (`src/codegen/native-strings-*.ts`) and the realm both call, so there is one copy of the scan.

### Target structure

**A. String methods move to their own module and become declarative.**
`builtin-method-algorithms.ts` is 262 lines and holds Object, Array, Math and String algorithms. The String ones move
to a new `src/ir/program/string-method-algorithms.ts`. The three existing hand-written functions (`trim`, `indexOf`,
`charCodeAt`) and the five new ones share one shape: receiver check (`stringMethodReceiver`), ToString of the
receiver, argument conversions left to right, one native call, box the answer. They become rows of one table keyed by
`NATIVE_STRING_PROTOTYPE_ALGORITHMS`, built by one function; `STRING_ALGORITHMS` in `dynamic-prototype-methods.ts`
is that table. A row states only what differs: its arguments (a string with its absent default; a position with the
value an absent or `undefined` argument takes), how positions combine into the native call's operands, the native
callable, and the answer's type (string, index, code unit).

**B. Index arithmetic is IR, the native side stays minimal.**
`slice`, `substr`, `substring` and `charAt` all reduce to "the substring from `from` to `to`" after integer
arithmetic on the positions and the length. That arithmetic is backend-independent, so it is written once in the IR
(a small set of helpers in the new module: ToIntegerOrInfinity as `i32.trunc_sat_f64_s`, which already maps NaN to 0
and saturates; relative index `n < 0 ? max(len + n, 0) : min(n, len)` with `select`; the length from the existing
`string.len` instruction). The realm gains two callables only:

- `js.object.string-substring(string, from: i32, to: i32) -> string`: clamp both to `[0, len]`, swap if reversed,
  answer a view. Its body is legacy `__str_substring`'s, moved to
  `src/runtime/wasmgc/values/string-substring-body.ts` as a pure builder with the carrier option
  `buildStringIndexOfDefinition` has; `emitStrSliceCharHelpers` calls it. Legacy bytes do not change.
- `js.object.string-last-index-of(haystack, needle, from: i32) -> i32`: legacy `__str_lastIndexOf`'s body, moved the
  same way to `src/runtime/wasmgc/values/string-last-index-of-body.ts`.

Per method (§ numbers are ECMA-262):

| method        | operands of the native call                                                                             |
| ------------- | -------------------------------------------------------------------------------------------------------- |
| `substring`   | `substring(int(start), end === undefined ? MAX : int(end))` (§22.1.3.25; the body clamps and swaps)      |
| `slice`       | `from = rel(int(start))`, `to = end === undefined ? len : rel(int(end))`, `substring(from, max(from, to))` (§22.1.3.22) |
| `substr`      | `from = rel(int(start))`, `count = length === undefined ? MAX : int(length)`, `substring(from, from + min(max(count, 0), len - from))` (§B.2.2.1) |
| `charAt`      | `p = int(pos)`, `substring(p, p < len ? p + 1 : p)` (§22.1.3.2; no overflow at `p = MAX`)               |
| `lastIndexOf` | `last-index-of(S, ToString(search), NaN(ToNumber(pos)) ? MAX : int(pos))` (§22.1.3.11 step 6: NaN is +∞) |

An argument that is statically absent takes its default without a run-time test; one that may be `undefined` is
tested with the existing `anyKind`.

**C. A string's own keys are answered in the member-access chain.**
`src/ir/program/dynamic-member-access.ts`: `stringOwnKey` today reports the key as missing. For a read it becomes
the string arm's answer instead:

- constant `length`: `string.len` of the receiver's string, boxed (`js.number.box`);
- constant index key `"i"`: where `i < len` the one-unit substring, else what the arm answers today for a key the
  wrapper lacks (the held prototype's [[Get]], or `undefined`): one code path with the non-own keys;
- computed key (`computedAccess`'s `primitive` arm, string receiver): where the key is a number that is an integer
  in `[0, len)`, the one-unit substring; a number that is no index reads the canonical string key the same way a
  constant non-own key does; any other key kind keeps today's abort (follow-up).

A write of `length` or an index key to a string primitive is unchanged (it is already the wrapper's `false` answer /
TypeError, which is correct for a read-only own property). `delete` keeps `stringOwnKey` as its refusal.
`ownProperty` in `builtin-method-algorithms.ts` keeps its abort for a string receiver (follow-up).

The string's own-key answers live in a new `src/ir/program/string-own-properties.ts` (the unit string read, the
length read), used by both the constant and the computed read; `dynamic-member-access.ts` (698 lines) only calls it.
The one-unit substring is the same helper `charAt` uses.

### What it reuses, and the duplicate it removes

- Reuses: `identityRung`, `stringMethodReceiver`, `stringOf` / `toNumber`, `string.len`, the flatten reservation,
  the `inherited` / `objectRead` path for non-own keys, legacy's substring and lastIndexOf bodies.
- Removes: the three near-identical hand-written algorithm functions (one table instead); the inline
  `__str_substring` and `__str_lastIndexOf` bodies in `src/codegen/native-strings-basics.ts` /
  `native-strings-search.ts` (moved, shared).

### Byte identity

- JS-host (`gc`) and ordinary-pipeline output: unchanged (`scripts/byte-diff-corpus.mts --corpus sample` against a
  base checkout). The two moved legacy bodies must emit the same instructions.
- `npm run -s check:prepared-bytes`: a program that spells none of the new names and reads no string's `length` or
  index is unchanged. Programs in that corpus that read a string's `length`/index now compile an answer instead of
  an abort: any difference is listed in the PR with its cause.

### Code-quality acceptance criterion

- One table row per String method; no per-method function that repeats the receiver check, the ToString or the
  boxing. Adding a sixth method that reduces to a substring is one row and no new native callable.
- No new file over 300 lines, no new function over the func-budget; `dynamic-member-access.ts` and
  `builtin-method-algorithms.ts` do not grow (the latter shrinks).
- No native body exists twice (legacy and realm share the builder).
- Index arithmetic appears once (the helpers), not per method.

## Acceptance

`tests/issue-7693-string-members.test.ts`, each sub-check compared with node (`agreesWithNode`), on dynamic and on
typed receivers:

- `length`: ASCII, empty, a surrogate pair (`"a😀".length === 3`), a concatenation result, `this.input.length`.
- index: constant and computed; in range; out of range, negative, fractional and NaN (`undefined`); a lone surrogate
  half (`"😀"[0]`).
- `slice`: no arguments, one, two, negative start and end, `end` `undefined`, start past end, NaN, ±Infinity.
- `charAt`: in range, out of range, negative, absent argument, Infinity.
- `lastIndexOf`: found, not found, with position, position `undefined` / NaN (whole string), empty needle.
- `substr`, `substring`: negative start, absent length / end, swapped `substring` bounds.
- `indexOf` not found and `charCodeAt` out of range still agree (regression guard for the table conversion).
- a method called on `undefined` / `null` throws the TypeError node throws.
- acorn shapes: `this.input.slice(this.start, this.end)`, `this.input[this.pos] === "{"`,
  `this.input.lastIndexOf("\n", p - 1) + 1`, `this.input.charAt(end)`, `word.length`.

Existing tests that pin the old abort text (`needs its own length and index properties`) move only where the read
now answers; each moved expectation is named in the PR.

## Result

Implemented as planned (A, B, C), in three commits on the branch: the moved legacy bodies, the method table, the own
keys with the tests.

- **Legacy bodies moved, not copied.** `__str_substring` → `src/runtime/wasmgc/values/string-substring-body.ts`,
  `__str_lastIndexOf` → `string-last-index-of-body.ts`, each with indexOf's carrier option. The carrier cast and
  flatten preamble of a string parameter is one helper, `flatStringParams` (`string-equality-body.ts`), which indexOf
  now uses too. Legacy (gc / standalone / wasi) bytes unchanged.
- **One table.** `src/ir/program/string-method-algorithms.ts`: a row per method (`trim`, `indexOf`, `lastIndexOf`,
  `charCodeAt`, `charAt`, `slice`, `substr`, `substring`) over one algorithm (receiver check, ToString, conversions
  left to right, one native call, the answer). `builtin-method-algorithms.ts` lost its three String functions
  (262 → 162 lines); `dynamic-prototype-methods.ts` has no per-method table any more. Prepared bytes of programs that
  call trim / indexOf / charCodeAt are unchanged (checked against `d93a7ae7`).
- **Own keys.** `src/ir/program/string-own-properties.ts` answers `length`, a constant index key and a computed Number
  key; `dynamic-member-access.ts` only calls it. The read of a key a primitive does not own (the realm object it
  reads through, else Object.prototype's method or `undefined`) moved with `objectRead` into
  `src/ir/program/dynamic-member-reads.ts`, so a constant key and a string's non-index Number key read through the
  same arm (`dynamic-member-access.ts` 698 → 667 lines).
- **A method name makes no String object.** Spelling a String method the realm runs holds String.prototype
  (`ProgramObjects.wrappers`, as #7661 did for `trim`), but only `ProgramObjects.stringObjects` (String's wrappers
  obtained the pre-#7661 ways: `new String`, `String.prototype`, `Object(v)`, a held `valueOf`) makes an object's
  index key the String-object abort. Before this split, `o[0]` on any object aborted in a program that said `.slice`
  (or, latent since #7661, `.trim` / `.indexOf` / `.charCodeAt`). No path makes a String object from a primitive
  `this` (only `js.object.create-wrapper` does, at those sites), so a sloppy method on String.prototype needs no row.

Adjustments to the plan:

- The index arithmetic lives in its own module, `src/ir/program/string-positions.ts`, used by both new modules (the
  plan put it in the method module, which the own-key module would then have imported for it).
- An `undefined` end (`slice`, `substring`) or count (`substr`) is +∞ rather than the length: the substring callable
  clamps it, so no row needs the length for it, and the test needs no branch: ToNumber of `undefined` runs no code, so
  the conversion runs first and a `select` takes +∞ where the argument is `undefined`.
- The one-unit substring shared by `charAt` and an own index key is the `unitEnd` position helper with the substring
  callable, not a separate builder. The IR's `string.char_at` is not used: the Prepared native string value plan joins
  only `string.const`, `string.eq`, `string.len` and `string.concat`, and refuses every other `string.*` instruction
  at preparation ("has no native string output resource join", `native-string-output-requirements.ts` `selectUse`).
  Binding a char-at provider there is its own change.
- Review fixes: `positions()` appends its arithmetic to the caller's buffer instead of owning the algorithm's; the
  computed Number key is narrowed by `computedAccess`'s own `keyAs`; comparisons are typed `BOOLEAN`; rows name the
  substring callable by its literal id.

Changed expectations in existing tests: `tests/issue-7350-b3b0-wrapper-catalog.test.ts` (the native String members),
`tests/issue-7354-str-strings.test.ts` (a script var's string length answers; the refused method is now
`toUpperCase`), `tests/issue-7354-o4-member-read.test.ts` (a string's length answers),
`tests/issue-7579-array-literals.test.ts` (a computed index of a string, in range and past its length, answers).

Follow-ups (out of scope, still the run-time abort): a computed string key on a string receiver (`s["length"]`, a
`for-in` key); `hasOwnProperty` / `in` / `delete` of a string's own keys and a String object's index keys (#7350 B3c);
`replace` / `split` with a string pattern.

## Adversarial review before the PR (2026-12-03, lane L7716 finishing L7693's branch)

A fresh-context review of the diff against the plan gave the verdict *quality goal not met*. Fixed:

- **B1 (bug):** the `in` operator's index-key miss still asked `wrappers.has("String")`, which means String.prototype
  is held, instead of asking whether a String object can exist. So `(5 in o)` aborted in any program that spells
  `.slice` (also `.trim` and the other names). Fixed through one predicate, `mayHoldStringObjects`
  (`dynamic-value-kinds.ts`), which every site now uses: `in`, borrowed `pop`, the own-property guard and both member
  access arms (Q1). A test row covers it.
- **Q2:** one `isStringOwnKey(kind, name)` for both the read and the delete arm.
- **Q3:** the string bodies' scratch locals come after the declared frame (`flatStringParams`, new
  `string-flat-params.ts`). Emitted bodies are byte-identical. (The bodies' own locals were still counted by hand
  until the release review's round below.)
- **Q4:** the flatten helpers moved out of the equality body.
- **Q5:** `objectRead` takes a record.
- **Q6:** one realm call per method row.
- **Q7:** the argument kind is renamed `"bound"`.

Follow-ups:

- **Q8:** folded in the release-review round below.
- **Q9:** the Prepared native-string plan refuses the IR's `string.char_at`
  (`native-string-output-requirements.ts`), so the one-unit read is a substring with `unitEnd`. Binding a Prepared
  `char_at` provider is its own change: filed as #7738.

## Release review round (2026-12-03, REQUEST_CHANGES at `d4acd7c5`)

- **1 (blocking, fixed):** `s.length = v` on a string aborted ("prototype chain holds the key") once the program spelled
  `.slice` and the other new names, which hold String.prototype (String.prototype owns a `length`). `constantWrite`'s
  primitive arm now answers a string's `length` before the held-prototype lookup: a sloppy write is ignored, a strict
  one throws a TypeError ("Cannot assign to read only property 'length' of string"; V8 also names the string). Test
  rows for both modes; both fail without the fix. An index key is not short-cut: a string may not own it (past its
  length), and then a setter on the chain runs, so the lookup and its abort stay (a test row pins the abort).
  A computed-key write to a string (`s[k] = v`) stays the run-time abort, as before.
- **7 (blocking, fixed):** `tests/issue-3518-native-realm-requirements.test.ts` lists the five new String rows.
- **2 (fixed):** one `Abort`, exported from `dynamic-member-reads.ts`.
- **3 / Q8 (fixed):** one `Arm`, exported from `dynamic-value-chains.ts`, replaces the 7 private copies; the chain's own
  `branch` and `disjunction`, `MemberAccessBuilders.branch` and the other spelled-out arms in the files this PR touches
  take it too. Files the PR does not touch still spell the shape inline (`ordinary-to-primitive.ts`,
  `dynamic-comparisons.ts`, …): a type-only sweep there is left to a change that touches them.
- **4 (fixed):** `primitiveRead` takes the `PropertyGet` record, as `objectRead` does.
- **5 (fixed):** the accessor is gone; the field is `ProgramObjects.mayHoldStringObjects`, documented where it is
  declared.
- **6 (fixed):** `flatStringParams` names the frame's parameters and locals and answers each slot's index (`slots`);
  the index-of, lastIndexOf and substring bodies read named slots, no literal local index remains. The string
  parameters are typed as frame parameter names. Bytes unchanged.
- **Delta review at `bd333e4f` (blocking, fixed):** the three ToObject boxing sites (borrowed `join`, `pop`, a held
  `Object.prototype.valueOf`) asked `wrappers.has(wrapper)`, which since this PR is true in any program that spells a
  String method, so a borrowed `Array.prototype.join.call("abc")` boxed a String object the member-access guards no
  longer expect and answered wrongly instead of aborting. One predicate, `canMakeWrapper` (`dynamic-value-kinds.ts`:
  String objects where `mayHoldStringObjects`, any other wrapper where it is held), now answers at all three sites.
  Test rows: borrowed `join` with and without a separator aborts (both answered wrongly before the fix), a held
  `valueOf` boxes, borrowed `pop` throws node's TypeError.
- Merge of main: #7750 (a dynamic string's `length`) conflicted in the constant read's primitive arm; this PR's
  own-key read already answers `length`, so the branch's side is kept and #7750's test still passes.

## Notes carried from sibling PRs (2026-12-03, lane L7716)

These are recorded here because #7756's branch was in the merge queue, where a push would have taken it out.

- **#7756 nit:** `src/ir/from-ast.ts` imports `function-object-lowering.js` twice: as the namespace `functionObjects`
  and with a named `carrierOperand` import. Fold the named import into the namespace.
- **#7756 gap:** inside a function body, `var f = null || function () {…}` folds to a plain closure local, and
  `typeof f` refuses there with "typeof of non-static IrType (closure()->dynamic) is deferred". The module-level form
  answers. This was already on main before #7756.
- **Function-local closure property** (reported by #7756's review, measured on main `c091df9b`):
  `function f(){ var g = function(){}; g.p = 5; return g.p }` refuses the whole program at acceptance with "physical
  setup cannot be materialized … js.closure.call:0 needs runtime function materialization". A module-level function
  value, a local function declaration and a constructor static all work. Acorn has no such write (integration lane:
  AST scan), so the acorn yield is 0. The test262 yield is not measured.
