---
id: 7694
title: "Prepared path: Array.prototype push and indexOf through one array-method table"
status: in-progress
created: 2026-12-02
updated: 2026-12-02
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
  caller's `onString`: the TypeError for pop/push via `stringMutation`, the
  named abort for indexOf, whose answer would need the String's index
  properties the realm lacks), `lengthOfArrayLike`, `indexKey`, `setOrThrow`,
  `deleteOrThrow`, `setLength`. pop now uses them and keeps only its own steps.
- **Loops.** Legalized code already loops: `String.fromCharCode` ran a
  `while.loop` over a function slot. That loop is now `indexLoop`
  (`dynamic-index-loop.ts`), used by fromCharCode, by push's argument vector
  and by indexOf (with an early exit that leaves the slot at the found index).
  The slot allocator moved from a `dynamicBuiltinCall` parameter onto the
  legalization's builders (`indexSlot(name)`), so a rung can ask for one.
  fromCharCode's instruction sequence and value numbering are unchanged.
- **push through `call`/`apply`** reads the caller's argument vector: its count
  bounds the length check, and `indexLoop` Sets each element. No abort needed.
- **Cleanup.** `numberConst` in the leaf `dynamic-value-types.ts` replaces the
  four private `number` helpers of the files touched here.
- **Known gap.** push on a String *object* with arguments throws before it
  defines the new index property; the spec defines it first and then throws on
  `length`. Only a program that catches the error and inspects the String
  object sees the difference.
- **Measured.** `check:prepared-bytes` is identical to the base (all 804 rows).
  `byte-diff-corpus --corpus sample` was not run: no test262 checkout here.

## Follow-ups (not in this PR)

- `map` (1 call in acorn, needs callback invocation and array creation).
- `join` is PR #7716; when it lands after this one its rung moves into the table.
- `slice`, `lastIndexOf`, `concat`, `forEach`, `some`, `includes`: no array
  receiver in acorn today; one name plus one algorithm each when needed.
