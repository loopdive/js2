---
id: 7694
title: "Prepared path: Array.prototype push and indexOf through one array-method table"
status: in-progress
created: 2026-12-02
updated: 2026-12-03
priority: high
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7684
related: [7684, 7693, 7352]
---

# Array.prototype.push and indexOf on Prepared standalone

## Problem (measured 2026-12-02, main `d93a7ae7` plus PR #7723 head `c15ff0bf`)

Acorn (script form, `tests/dogfood/setup-acorn.mjs`) calls array methods on arrays
it holds as dynamic values (`this.context`, `this.labels`, `node.body`,
`scope.lexical`, ...). Counted in `dist/acorn.mjs` by receiver text:

| method | calls on arrays | state on the base |
| --- | --- | --- |
| `push` | 45 | fails (below) |
| `pop` | 13 | passes with PR #7723 (this branch is based on it) |
| `indexOf` | 12 (9 more are on strings, which pass) | fails |
| `map` | 1 | fails (follow-up) |
| `slice`, `lastIndexOf` | 0 (all 40 are on `this.input` and other strings) | not in this slice |

Probe: a few lines through `src/test262/test262-prepared-entry.ts` with
`target: "standalone"`, `allowJs: true`, compared with node.

- `var a = [1,2,3]; a.push(4)` and the same on a dynamic `o.a`: compile refusal
  `dynamic operation js.closure.call:1 in a program that creates no function value has no Prepared intrinsic`.
- `this.ctx.push(v, 9)` inside a prototype method: validates, then traps (`unreachable`).
- `s.lexical.indexOf('b')`: traps; without a function value the abort reads
  `call of a different builtin through a method value`.

PR #7723 lowers `pop` as one rung (a _rung_ is one entry of `heldBuiltinRungs`
in `src/ir/program/dynamic-prototype-methods.ts`: "if the callee is this
built-in function object, run this algorithm") with its own constant
(`ARRAY_POP_METHOD`), its own `BUILTIN_RUNG_NAMES.arrayPop` entry and its own
wrapper reservation. PR #7716 does the same again for `join`. Each further
method would repeat those four edits.

## Implementation Plan

Target structure, mirroring how String.prototype algorithms are already listed
(`NATIVE_STRING_PROTOTYPE_ALGORITHMS` → `BUILTIN_RUNG_NAMES.string` →
`STRING_ALGORITHMS`):

1. **One table.** `src/runtime/contracts/native-realm-catalog.ts`:
   `NATIVE_ARRAY_PROTOTYPE_ALGORITHMS = ["pop", "push", "indexOf"] as const`
   replaces `ARRAY_POP_METHOD`; `"Array.prototype"` in `NATIVE_MEMBERS` reads it.
   `builtin-prototype-keys.ts`: `BUILTIN_RUNG_NAMES.array` replaces `arrayPop`.
   `dynamic-prototype-methods.ts`: `ARRAY_ALGORITHMS = { pop, push, indexOf }`
   mapped to rungs exactly as `STRING_ALGORITHMS` is. `source-plain-objects.ts`:
   the wrapper reservation asks "is any array algorithm name read as a value",
   not `pop` alone. Adding a method is then one name plus one algorithm.
2. **Shared array-like steps**, new module `src/ir/program/dynamic-array-like.ts`:
   the pieces `dynamic-array-pop.ts` has today that every mutating array method
   needs: ToObject of the receiver with the String refusal, the length capped at
   2^53-1, the index key of a number, and Set/Delete that throw a TypeError on
   `false`. `dynamic-array-pop.ts` keeps only pop's own steps and imports them.
   `readArrayLikeLength` stays where #7723 put it (`dynamic-function-methods.ts`).
3. **`push`** (§23.1.3.23), new `dynamic-array-push.ts`: ToObject, length, a
   TypeError when length + argument count exceeds 2^53-1, `Set(O, ToString(len+i), arg, true)`
   for each argument in order, `Set(O, "length", …, true)`, returns the new
   length. Arguments come from `BuiltinCall.args`; a call that carries an
   `argumentVector` (through `call`/`apply`) follows whatever the existing
   vector readers do, or is the named run-time abort if the vector has no
   bounded reader.
4. **`indexOf`** (§23.1.3.17), new `dynamic-array-index-of.ts`: length, 0 → -1,
   ToIntegerOrInfinity of `fromIndex`, then a `while.loop` over
   HasProperty / Get / IsStrictlyEqual. It shares the rung name `indexOf` with
   the String rung; each tests its own callee identity. If the legalization
   layer cannot express the loop without a new mechanism, `indexOf` is split
   into a follow-up issue and this PR lands the table plus `push`.
5. No per-site special case, no new intrinsic unless the loop requires one, no
   JS-host import. JS-environment output stays byte-identical.

### Reuses / removes

- Reuses: `identityRung`, `realmCall("js.object.get|set|delete")`,
  `readArrayLikeLength`, `toObjectOf`, `receiverKinds`, `PREPARED_NUMBER_TO_STRING`,
  the existing strict-equality lowering.
- Removes: the per-method constant, rung-name entry and wrapper line that #7723
  introduces for `pop` (and that #7716 repeats for `join`).

### Code-quality acceptance

- `pop`, `push` and `indexOf` are sibling files of the same shape; no step
  (receiver, length cap, index key, checked Set) is written twice.
- `heldBuiltinRungs` gains no per-method arm: the array arm maps the table.
- No `loc-budget-allow` / `func-budget-allow` grant.

## Acceptance

- `tests/prepared-array-push.test.ts` and `tests/prepared-array-index-of.test.ts`
  (`agreesWithNode`): single and multi-argument push, push with no argument,
  the returned length, push onto an array reached through a variable and
  through `this.x` in a prototype method, a hole, a borrowed call on an
  array-like object, a String receiver (TypeError); indexOf found, missing,
  `fromIndex` (positive, negative, past the end), holes, `NaN`, and the same
  program holding a string so both `indexOf` rungs are live.
- `tests/prepared-array-pop.test.ts` (from #7723) still passes unchanged.
- `npm run -s check:prepared-bytes` identical to the base, or the difference
  explained here; ordinary-pipeline bytes unchanged
  (`scripts/byte-diff-corpus.mts --corpus sample`).
- All source-ratchet gates green with CI's base.

## Implementation notes (2026-12-02)

- **Table.** `NATIVE_ARRAY_PROTOTYPE_ALGORITHMS` → `BUILTIN_RUNG_NAMES.array` →
  `ARRAY_ALGORITHMS`; `heldBuiltinRungs` maps it like the String table. The
  wrapper reservation asks whether any name of the table is read as a value.
- **Shared steps** (`dynamic-array-like.ts`): `arrayLikeReceiver` (ToObject,
  nullish TypeError, unheld-wrapper abort; a String or String object answers the
  caller's `onString`), `lengthOfArrayLike` (it also hands a caller its 2^53 - 1
  constant), `whereNonEmpty`, `indexKey`, `setOrThrow`, `deleteOrThrow`,
  `setLength`, and the integer steps `nonNegative`, `toIntegerOrInfinity`,
  `readArrayLikeLength`, which `Function.prototype.apply` (CreateListFromArrayLike)
  imports from here. pop now uses them and keeps only its own steps.
- **String receivers.** pop, and push without arguments, answer the TypeError
  (`stringMutation`): their first write fails (pop's Delete of the last
  character or Set of `length`, push's Set of `length`) before any observable
  step. push *with* arguments would first Set the new index (on a primitive, a
  setter on `String.prototype` fires; on a String object the index is defined)
  and only then fail on `length`; the realm cannot define a String object's
  index, so that call is the named run-time abort (`stringIndices`, the same
  abort indexOf takes, whose answer needs the String's index properties). Through
  `call`/`apply` the argument vector's count decides at run time.
- **Loops.** Legalized code already loops: `String.fromCharCode` ran a
  `while.loop` over a function slot. That loop is now the core of
  `dynamic-index-loop.ts`: `indexLoop` (a body per index: fromCharCode, push's
  argument vector) and `indexSearch` (the first index where a test holds, the
  test extending the loop's condition: indexOf). The slot allocator moved from a
  `dynamicBuiltinCall` parameter onto the legalization's builders
  (`indexSlot(name)`), so a rung can ask for one. fromCharCode's instruction
  sequence and value numbering are unchanged.
- **push through `call`/`apply`** reads the caller's argument vector: its count
  bounds the length check, and `indexLoop` Sets each element.
- **Cleanup.** `numberConst` in the leaf `dynamic-value-types.ts` replaces the
  private `number` helpers and inline f64 constants of the files touched here
  (`dynamic-date.ts`, `dynamic-object-statics.ts`, `builtin-method-algorithms.ts`).
  `dynamic-realm-calls.ts` now holds the one `typeErrorAnswer` (a TypeError
  whose arm answers `undefined`; eight copies replaced) with `TO_OBJECT`, and
  `closureCall` and `getNamed`, which the array and Function.prototype modules
  share.
- `bind`'s `boundLength` keeps its own `f64.trunc`: its value is already a
  Number (`js.number.unbox` under the `number` kind), so the shared
  `toIntegerOrInfinity` (whose first step is the full ToNumber) would emit a
  conversion that cannot run and change bind's bytes.
- `scripts/compiler-boundaries.json`: the new modules form one block with the
  array family, leaf first (`dynamic-index-loop`, `dynamic-array-like`), then
  pop, push, indexOf, then the existing `dynamic-array-constructors`.
- **pop's TypeError messages changed** (the order of Get, Delete and Set is
  unchanged): "Array.prototype.pop cannot remove a character or set a String's
  length" → "Array.prototype.pop cannot change a String's length or characters";
  "Cannot set length in Array.prototype.pop" → "Cannot set property in
  Array.prototype.pop". "Cannot delete property in Array.prototype.pop" and
  ToObject's message are unchanged.
- **Wrapper reservation** (`source-plain-objects.ts`) now fires when any of
  pop, push or indexOf is read as a value, not pop alone.
- **Cost.** Each named call site inlines the whole algorithm, and each indexOf
  site has its own f64 slot. Not measured on acorn (a whole acorn compile takes
  more than 20 minutes).
- **Measured.** `check:prepared-bytes` is identical to the base (all 804 rows),
  also after the review fixes. `byte-diff-corpus --corpus sample` was not run:
  no test262 checkout here.
- **Gaps met by the tests, outside push/indexOf:** in a program holding String
  objects, an index read (`fixed[0]`) is the abort "member read '0' of an object
  that may be a String object"; the String receivers and the element checks are
  therefore separate programs. A getter that runs `delete this[1]` (or
  `delete g[1]`) is the abort "member delete '1' of an object that may be a
  String object", so the HasProperty-before-Get case with a deleting getter is
  not in the tests.
- **join (#7716) is in the table** since the merge of main (2026-12-03): the
  fourth name of `NATIVE_ARRAY_PROTOTYPE_ALGORITHMS`, with no constant, rung
  name or rung of its own. It now reuses `lengthOfArrayLike`, `indexKey`,
  `typeErrorAnswer` and `numberConst`; `check:prepared-bytes` is identical to
  the post-merge base. Through the table, the wrapper reservation now also
  fires when `join` is read as a value (a borrowed join on a Boolean or Number
  receiver boxes instead of aborting). The index loop uses main's general
  `slot(name, type)` allocator in place of `indexSlot`.
- **Realm catalog test.** `tests/issue-3518-native-realm-requirements.test.ts`
  lacked `%String.fromCharCode%`, `%String.prototype.charCodeAt%` and
  `%String.prototype.indexOf%` on main `d61e7403` (fixed on main since); this
  lane adds the four Array.prototype ids.

## Follow-ups (not in this PR)

- `map` (1 call in acorn, needs callback invocation and array creation).
- join's receiver (`unlessStringObject`, a String primitive converted rather
  than the String arm of `arrayLikeReceiver`) and its two-slot loop (output and
  index) keep #7716's shape: moving them onto `arrayLikeReceiver` and
  `indexLoop` changes the emitted instructions, so it needs its own measured
  change.
- `slice`, `lastIndexOf`, `concat`, `forEach`, `some`, `includes`: no array
  receiver in acorn today; one name plus one algorithm each when needed.
