---
id: 8332
title: "Prepared: Uint8Array to and from base64 and hex (ES2026)"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-22
priority: medium
horizon: m
feasibility: hard
reasoning_effort: max
task_type: feature
area: ir
language_feature: uint8array-base64
sprint: current
goal: ir-full-coverage
related: [7978, 8070, 8098, 8168]
assignee: "ttraenkler/senior-dev-8332"
# 2026-12-21 (#8332): +19 lines: the catalog rows of Uint8Array's two statics and its prototype's four methods (their
# Method lists, their native-member entries, their properties and member rows in `typedArrayRows`). The catalog is the
# only place a realm row can be declared; the names and lengths live in realm-buffer-family.ts, every algorithm in
# src/ir/program/ and the bodies in src/runtime/wasmgc/values/.
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8332 — Uint8Array base64 and hex on the Prepared path

## Problem

ES2026 adds six built-ins to Uint8Array (§23.3): `Uint8Array.fromBase64`, `Uint8Array.fromHex`, and
`Uint8Array.prototype.setFromBase64`, `setFromHex`, `toBase64`, `toHex`. The realm of the Prepared path had none of
them.

Measured 2026-12-21 on main f7a235c5be, `TEST262_COMPILER_PATH=ir`, target standalone, the 68 files under
`test/built-ins/Uint8Array/` (run `probe-ir-results-m1.jsonl`, the lead's baseline): 4 pass. The other 64 by first
failure:

| Bucket | Files | Cause |
| --- | --- | --- |
| a thrown value the harness cannot read | 40 | the method is `undefined`: the call's TypeError or the assertion's Test262Error |
| `unmodelled:%TypedArray%` | 18 | `Uint8Array.fromHex` is read through to the identity-only %TypedArray% |
| `dyn.json_stringify` | 2 | an assertion that failed formats its message |
| compile timeout (10 s) | 2 | not related to these built-ins |
| `class … extends Uint8Array` (#8167) | 2 | `ignores-receiver.js` subclasses Uint8Array |

## Implementation Plan

### Where the byte loop lives

Decision: in a runtime body under `src/runtime/wasmgc/values/`, not in IR nodes.

- No step of the loops can run the program's code. Every observable step (the receiver's validation, the String test,
  the options' Gets, the bounds test, the throw) comes before or after the loop. That is the split the buffer family
  already has: the legalization writes the steps that can call the program, the realm's bodies own the steps on the
  internal slots (`dynamic-buffer.ts`, `realm-typed-array-bodies.ts`).
- As IR nodes, each byte would be a realm call (`js.object.typed-array-set`, an f64 index and an f64 value), each code
  unit another, and the decoder's state (chunk, chunk length, read, written) four slots of every calling function,
  inlined at every call site.
- Base64 and hex share one structure (validate, decode under a maximum length, write), so one body builder serves
  both: the alphabet is a selector the body reads.

### Structure

- **Contracts** (`realm-buffer-family.ts`, next to the TypedArray contracts; `manifest.ts`,
  `ordinary-object-callables.ts`, `native-realm-buffers.ts`): the alphabets and last-chunk modes as selector lists, and
  three contracts.
  - `js.object.uint8-array-decoded-length(text, alphabet, lastChunkHandling, maxLength) -> length`: the length of
    [[Bytes]], -1 for a SyntaxError.
  - `js.object.uint8-array-decode(text, alphabet, lastChunkHandling, into) -> read`: the same decoding written into a
    Uint8Array, whose length is the maximum length; [[Read]].
  - `js.object.uint8-array-encode(typedArray, alphabet, omitPadding) -> text`.
- **Why two decode contracts.** A realm call answers one value and FromBase64's record has three ([[Read]], [[Bytes]],
  [[Error]]). `fromBase64` needs the length before it can allocate a buffer of exactly that size, so a counting pass
  exists anyway; `setFromBase64` uses the same pass for `written` and the error. Both passes are one loop
  (`decodingBody`) that differs in what it does with a byte and what it answers. Rejected: packing three fields into
  one number (62 bits do not fit an f64), a mutable global for the second answer, a scratch object per call.
- **Bodies** (`src/runtime/wasmgc/values/`, three new modules, one concern each):
  - `realm-uint8-array-alphabets.ts`: one table-driven character translation (`translated`) that serves the base64
    alphabets both ways, hex both ways and the whitespace test.
  - `realm-uint8-array-decode.ts`: `hexDecoding`, `base64Decoding` (the specification's loop, chunk by chunk, so
    [[Read]] moves only past a whole chunk and bytes before an error stay written) and `partialChunk`
    (DecodeBase64Chunk).
  - `realm-uint8-array-encode.ts`: one encoder loop over groups of 1 byte (hex) or 3 bytes (base64).
- **IR** (`src/ir/program/dynamic-uint8-array-text.ts`, new, beside `dynamic-typed-array-methods.ts`): one algorithm per
  shape, parameterised by the form (`TextForm`: base64 reads options, hex has constants): `from`, `setFrom`, `to`.
  Shared steps: `validateUint8Array`, `whereString`, `option` (GetOptionsObject, Get, then `oneOf` or ToBoolean),
  `decoded` (the count, the SyntaxError).
- **Catalog** (`native-realm-catalog.ts`, in `typedArrayRows` at the Uint8Array constructor): the two statics and four
  methods as rows and as own properties of %Uint8Array% and %Uint8Array.prototype%; rungs in
  `dynamic-prototype-methods.ts`; the pinned owners in `native-realm-requirements.ts` become one list
  (`TYPED_ARRAY_FUNCTION_OWNERS`).

### Reuse, and duplicates removed

- Reused: `requireReceiverBrand`, `requireInBounds`, `arrayLength`, `allocated`, `getNamed`, the realm error answers,
  identity rungs, the kind chains, `localSlotTable`, `carrierOf`.
- `dataObject` (`dynamic-realm-calls.ts`): OrdinaryObjectCreate plus CreateDataProperty of named values. It replaces
  the two hand-written copies (`iterResult`, `settledObject`) and builds `{ read, written }`.
- `incompatibleReceiver` (`dynamic-builtin-methods.ts`): the one text of the incompatible-receiver TypeError.

### Specification order (each has a test)

- `toBase64`: ValidateUint8Array, GetOptionsObject, `alphabet`, `omitPadding`, then the bounds test.
- `fromBase64`: String test (no ToString), GetOptionsObject, `alphabet`, `lastChunkHandling`, decode, SyntaxError,
  then a new Uint8Array (never `this`'s construction).
- `setFromBase64`: ValidateUint8Array, String test, the options, the bounds test, decode at most the receiver's length,
  write, then the SyntaxError, else `{ read, written }`.
- An option's value is compared as a String, never converted; a non-object `options` is a TypeError before any Get.
- Whitespace is TAB, LF, FF, CR and SPACE only.

### Acceptance

- Correctness: `tests/issue-8332-prepared-uint8array-base64-hex.test.ts` passes on the Prepared path; the 68 test262
  files pass except those blocked outside this issue; no file of the list goes from pass to not pass.
- Code quality: one decode loop per alphabet family and one encode loop, each written once for both answers; one
  algorithm per built-in shape for both forms; no third copy of the data-object builder; no new IR instruction kind;
  each new file under 450 lines.

## Result

Measured on 2026-12-21 with `POOL=1 .tmp/run.sh` (`TEST262_COMPILER_PATH=ir`, target standalone, honest oracle) on
the 68 files of the lane list. Before: the lead's run `probe-ir-results-m1.jsonl`, main f7a235c5be. After: run `b3`,
branch head 6ac97986e4 (this branch merged with main a45100cc3f).

| family        | files | before | after (run b3) |
| ------------- | ----- | ------ | -------------- |
| fromBase64    | 13    | 0      | 12             |
| fromHex       | 9     | 0      | 7              |
| setFromBase64 | 17    | 1      | 17             |
| setFromHex    | 12    | 2      | 11             |
| toBase64      | 10    | 0      | 9              |
| toHex         | 7     | 1      | 5              |
| total         | 68    | 4      | 61             |

No file that passed before fails after. The box was shared by four lanes (load average 8 to 18), and five files of
run `b3` ended as `compile_timeout (10s)`. A rerun of those five alone (run `b3r`, same head) passed three
(`toHex/name.js`, `fromHex/length.js`, `setFromHex/length.js`), which gives 64 of 68 across the two runs.

What still fails:

- `fromBase64/ignores-receiver.js` and `fromHex/ignores-receiver.js`: compile error, `class Subclass extends
  Uint8Array` is refused by the Prepared path (#8167, another lane).
- `toBase64/receiver-not-uint8array.js` and `toHex/receiver-not-uint8array.js`: `compile_timeout (10s)` in both runs
  and in the baseline. They include `testTypedArray.js`. Whether they pass once they compile was not measured.

Not covered:

- The RangeError for a result longer than the string limit in `toBase64`/`toHex` has no test (it needs an array of
  several hundred megabytes).
- `Int8Array.fromBase64` (the static read through another constructor, which is `undefined`) still stops with
  `unmodelled:%TypedArray%`, as every other own-property miss on those constructors did before this change.

Side effects of the shared `dataObject` helper: `iterResult` (generators) and `settledObject` (`Promise.allSettled`)
now build their result through it, so the instruction order of those programs changes. Their tests
(`tests/issue-8038`, `tests/issue-8091`, `tests/issue-8114`, `tests/issue-8097`) pass.

`tests/issue-3518-native-realm-requirements.test.ts` failed on main before this change: four ids of earlier changes
were missing from its pinned list (`%Array.prototype.toLocaleString%`, `%Symbol.for%`, `%Symbol.keyFor%`,
`%get TypedArray.prototype.Symbol.toStringTag%`). They are added here next to their constructors, because the hook
runs every changed root test.

Test: `tests/issue-8332-prepared-uint8array-base64-hex.test.ts` (9 batched programs, expectations compared with
Bun 1.4.4).

## Review (lane-builtins, 2026-12-22): REQUEST CHANGES, all addressed

Measured with `.tmp/probe.mts` (strict Prepared path, standalone, no harness) on 2026-12-22, against a copy of
main 14342e0bf5, the main merged into this branch.

1. **Regression, fixed.** `Object.getOwnPropertyNames` and `Reflect.ownKeys` of `Uint8Array` or
   `Uint8Array.prototype` trapped (`unmodelled:%Uint8Array.prototype%`) unless the program spelled all six names.
   The two owners now pin their functions in `pinDataMethods`' `static` mode, which holds all of them where a query
   of all keys can reach the owner. That mode knew `js.object.own-names` only; it now also knows
   `js.object.own-keys` (`WHOLE_KEY_QUERIES`), which the other families in that mode gain too:
   `Reflect.ownKeys(Object)` trapped on main and now answers.
2. **Bytes, fixed.** The three text contracts are reserved only in a realm that holds one of the six functions
   (`reserveNativeRealmBuffers`, `uint8ArrayText`). `var t = new Int8Array(2); t[0] = 1;` is 61,363 bytes on main
   and 61,363 bytes here (65,026 before the fix).
3. **Proxy as options, fixed.** The options argument is tested once (`optionsObject`, a Proxy is an Object) and each
   option is read by `proxyGet` where the argument is a Proxy. A revoked Proxy takes the same route as `proxy.x`;
   it has no test, because `Proxy.revocable` cannot be called on this path on main either (run-time abort).
4. `HEX` is a form with a fixed alphabet and no option; an option carries its name once.
5. One test of the argument and both Gets under it (`selected`): the TypeError still precedes the first Get, and the
   order alphabet, then the second option, stays.
6. `i32Local`, `i32If`, `increment`, `equals`, `shifted` moved to `emit-idioms.ts`; `realm-typed-array-keys.ts` and
   `realm-string-split.ts` use them instead of their copies. Left alone: `regexp-named-captures.ts`' `increment`
   (it adds an instruction sequence, not a constant, and belongs to the RegExp lane) and `unitAt` of
   `realm-typed-array-keys.ts` (bound to that body's locals and string layout).
7. `settledObject` builds its status String without the key helper; `toBase64`/`toHex` no longer name the decoding
   operations in `requires`; no line over 120 columns; the test header says where Bun differs from the specification.

Cost that remains: a program with a typed array and a whole-key query on a receiver the compiler cannot resolve
holds the six (81,765 bytes on main, 90,329 here, `.tmp/s6.js`), because that receiver may be `Uint8Array.prototype`.

Tests added: the whole-key queries without the names, a program that names only `toHex`, a Proxy as options (9
programs in the file now).

### Recheck (fresh context, 2026-12-22, head 0e2473ad7c against main 14342e0bf5)

Points 1 to 3 hold, over about 65 programs. One more regression of the same cause, fixed: `Object.freeze` and
`Object.seal` of `Uint8Array.prototype` (and `Object.seal(Uint8Array)`) ran on main and trapped here, because
`js.object.set-integrity` walks every own key too. It joins `WHOLE_KEY_QUERIES`, with a test. Side effect:
`Object.freeze(Math)`, which traps on main and still traps, grows from 50,795 to 73,185 bytes.

"Byte-identical" holds for typed array programs without computed keys and whole-object operations. Otherwise a
computed key read costs 447 to 470 bytes, `freeze`/`seal`/`isFrozen` or the own names of a resolved other object 281
to 309 bytes, and `slice(1)` differs in one byte at the same size.

Run `fin1` (2026-12-22, eeafb41dff, main ecf91d16e1 merged, pool size 1): 64 of 68 pass in one run. The other four are
the two `ignores-receiver.js` and the two `receiver-not-uint8array.js` named under Result.

### Follow-up after the merge (2026-12-22)

`dynamic-uint8-array-text.ts` imported the alphabets and the `lastChunkHandling` modes from the runtime catalog, one
more value import from `src/ir` to `src/runtime` (22 → 23 in `check:import-cycles`). They are data that the IR and the
realm bodies share, so they moved to `src/shared/contracts/uint8-array-text.ts`; both sides read them there.
