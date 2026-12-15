---
id: 7992
title: "Prepared path: array elements in a dense vector"
status: ready
created: 2026-12-15
updated: 2026-12-15
priority: high
horizon: l
feasibility: hard
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7981, 7983, 7985, 7987, 7991, 7354]
assignee: "ttraenkler/claude-perf"
reasoning_effort: max
---

# #7992 — Array elements in a dense vector

Child of [#7682](./7682-acorn-at-v8-optimizing-tier-speed-on-the-ir-path.md).

On the path we measure (the Prepared whole-program path, `TEST262_COMPILER_PATH=ir`), a JavaScript array
is a hash table: `arr[3]` looks up the string `"3"`. This issue stores the elements of an ordinary array
in a plain vector with an integer length, so `arr[i]`, `arr.length`, `push` and `pop` become a type test,
a bounds test and a load. An array that does something a vector cannot express (a getter on an index, a
hole, `Object.freeze`) is turned into today's table once and behaves exactly as today. For Acorn this is
worth an estimated 4 % of the function calls per parse; for array-heavy programs it is the difference
between a hash lookup and a load per element, which slice 1 measures.

## Problem

`function idx(arr, i) { return arr[i]; }`, compiled on the Prepared path at main `9eaea0239f`, is 2,648
lines of Wasm text with 15 call sites of the generic property read (probe, notes section 2). For an array
and an integer index the code that runs is:

1. Six failed kind tests on `arr` (string, number, boolean, undefined, null, function; eight where the
   program also has BigInt and Symbol values): the object arm is the untested remainder of `KIND_ORDER`
   (`src/ir/program/dynamic-value-kinds.ts:97`; chain in `memberAccess`,
   `src/ir/program/dynamic-member-access.ts:241`).
2. The index is made a string: `keyTextOf`, then `__ir_number_toString_native`, then `array-index-key`
   (`computedAccess`, `dynamic-member-access.ts:550`, its `byString` arm at `:623`). Keys from 16 up
   allocate a new string (`SMALL_INDEX_KEY_COUNT`, `src/runtime/wasmgc/values/string-index-key-body.ts:4`).
3. `js.object.get` with that string: a hash lookup in the array's property table.

The cause is the representation. An Array is the ordinary object struct plus one flag bit; its elements
and its `length` are entries of the hash table (`src/runtime/wasmgc/values/realm-array-bodies.ts:2-11`,
`buildArrayCreateDefinition` at `:103`). `push` does one lookup for `length`, one on each of two
prototypes to rule out an inherited index, then a define (`buildPushTail`,
`src/runtime/wasmgc/values/array-tail-read-body.ts:174-253`). A literal is one create call and one define
call per element (`arrayOf`, `src/ir/program/dynamic-array-constructors.ts:67`).

A typed `number[]` is no way out: on the Prepared path that declaration compiles to an abort body (a
function that stops the program when called; `src/ir/from-ast.ts:4460-4472`, probe `t1.ts`). Every array
there is the table-backed one.

## Measurement

One warm `parseSelf()` of Acorn, raw module, main `9eaea0239f`, 2026-12-15, call census
`perf-main-9eaea023/.tmp/census/census.json` (script `census-helpers/census.sh`, Node v22.23.5).

| Per warm parse | Count |
| --- | ---: |
| Function entries, all | 22,111,720 |
| Own-property searches (`findOwn`), all / from array helpers | 2,094,737 / 198,386 |
| Index made a key string (`array-index-key`) / of which allocate | 119,499 / 5,101 |
| Element accesses that convert a Number key (`__ir_number_toString_native`) | 51,360 |
| Tail reads `x[x.length - 1]` / `push` of one value / `pop` | 45,282 / 16,433 / 6,424 |
| Arrays created / element defines (literals with elements) | 8,926 / 17 |
| Allocations, all | 159,296 |

The three helpers account for 68,139 of the key strings; the other 51,360 are plain `arr[i]`. Each
created array allocates a table and a `length` entry (`buildArrayCreateDefinition`), so 8,926 of each.

Estimates, to be replaced by census numbers of slices 2 and 3:

- Entries saved per parse: about 0.9 million of 22.1 million (4 %). Derived from the call sequence of
  each operation as read in the source (element access about 14 calls, tail read 5, push 8, pop 4)
  times the counts above. Not traced.
- Allocations saved per parse: about 35,000 of 159,296 (tables, `length` and element entries, key
  strings; minus the vectors).
- Wall time: not predicted. Measured with `tests/dogfood/acorn-prepared-paired.mjs` before and after
  each slice. The brief's base is 108.7 ms against 10.6 ms in V8 (lead's box, main `28614f83`).

Not measured anywhere yet: array-heavy code. Slice 1 writes the micro-benchmark and reports Prepared
against V8 against the ordinary pipeline's typed arrays.

## Implementation Plan

### What changes

**1. A dense form.** A new struct type `$DenseArray`, a subtype of the realm's `$Object` with two more
fields: `elements`, a WasmGC array of values, and `length`, an `i32`. While an array is _dense_ its
`elements` field is set, its property table is absent (`props` is null) and the vector holds exactly
the elements `0 .. length-1`. An empty dense array is one allocation: it points at one shared
zero-length vector. The invariant of a dense array:

- every element is a writable, enumerable, configurable data property;
- there are no holes (a _hole_ is a missing index below `length`, as in `[1, , 3]`);
- `length` is writable;
- the array has no own property other than its elements and `length`;
- the object's `count` and `nextSeq` hold `length + 1`, the values the table form has after conversion.

Under that invariant an in-range read is an own data property: no prototype lookup, no marker to test.
The last line is the rule compact records follow: the ordinary define reads `count` before it reads the
table (`ordinary-object-descriptor-data.ts:345-348`), so a conversion in between must not change it.

**2. Conversion.** The first operation the dense form cannot express builds today's table once, on the
same object (identity is kept); the array is then in _table form_ for good and every path treats it as
today. Causes: an accessor or a non-default attribute on an index or on `length` (this covers
`Object.freeze` and `seal`, which redefine keys); anything that makes a hole (`delete arr[i]`, a store or
define past `length`, growing `length`); a named own property (`arr.foo = 1`, `arr["01"]`, `arr[-1]`);
and any table reader nobody listed (point 3). `new Array(n)` with n > 0 and a literal with an elision
are born in table form, as today.

No dense body converts by itself. A body that cannot serve a case falls through to today's code, and
that code's first table read converts. Conversion defines `length` and then each element through the
ordinary define, so the table is entry for entry what today's creation builds. It sets `elements` to
null and the dense `length` to 0, so the bounds test alone can never pass on a converted array. A dense
array has no place to hold an attribute: every attribute change needs a table entry, and an entry exists
only after conversion.

**3. The safety net: a null table never yields a wrong answer.** Compact records (#7983) already rewrite
every read of `$Object.props` in the finished module so that a null table is materialised first
(`mapRead`, `src/backend/wasmgc/program/compact-record-storage.ts:136-157`). The same gate gets a second
arm: null and not a record means a dense array; install an empty table and call this lane's fill
function. Any reader, listed or not, then sees a correct table. This lane's code never reads or writes
`props`, a table or an entry of a dense array (it tests its own `elements` field), so Session B's two
analyses that switch themselves off on an unknown table writer stay valid
(`compact-records.ts:32-44`, `receiver-layout.ts:88-112`).

This is why the table is absent rather than kept for named properties: three lookups read the table
without `findOwn` (`src/runtime/wasmgc/values/hinted-data-get.ts:98,121`, the fused read,
`ordinary-set-absent-chain.ts:108`), and with a table that merely lacks `length` they would answer
`%Array.prototype%`'s own `length`, 0 (`src/runtime/contracts/native-realm-catalog.ts:1030-1031`), in
silence.

**4. Paths that serve a dense array without converting it.**

| Operation | Served by |
| --- | --- |
| `arr[i]`, `arr[i] = v`, `arr.length` in source | three _try-forms_ (point 5) |
| `push` of one value, `pop`, tail read | a dense head in `buildArrayTail`; the table body stays behind it for arrays in table form |
| Generic [[Get]], [[Set]], [[HasProperty]], has-own with a string key (`arr["2"]`, for-in bodies, a `null` element) | a dense arm behind one test of the array flag at the head of `js.object.get`, `set`, `has`, `has-own`; the hinted read skips arrays by the same flag test |
| [[DefineOwnProperty]] of a full data descriptor at `index <= length` (literals, `JSON.parse`, `split`) | a dense head in `buildArrayDefineDefinition` |
| A method lookup (`arr.push`, `arr.foo`): own-property search with a named or out-of-range key | answers "absent" without converting (request R3) |
| The eight built-in algorithms (`pop, push, indexOf, join, forEach, every, filter, concat`) | the try-forms, through the shared helpers of `src/ir/program/dynamic-array-like.ts` |
| [[OwnPropertyKeys]] (`Object.keys`, `getOwnPropertyNames`, for-in), `length` truncation | converts at first; a native arm in slice 5 if the conversion count asks for it |
| Own descriptor, accessor, attributes, delete, freeze, seal | conversion |

**5. Try-forms in legalization.** Three contracts in the convention `push` and `pop` already use: call a
helper first, run the unchanged code when it answers "miss".

- `js.object.try-array-element(recv, key)`: dense array, key a small integer in range: the element.
- `js.object.try-array-store(recv, key, value)`: in range: store; `key == length`: append (point 6).
  Answers a boolean.
- `js.object.try-array-length(recv)`: the length.

They are emitted before the kind chain (after the string test where the receiver may be a string), so a
hit costs one call and no kind test. A miss is null, as for the three existing helpers; JS `null` is the
null reference (`dynamic-value-kinds.ts:68`), so a `null` element reads as a miss and is then served by
the generic read from the vector. They are keyed on the operation, not on a source shape.

**6. Appending respects the prototype chain.** `arr[arr.length] = v` and `push` are [[Set]]: an index
property or a setter on a prototype must win. Checked per append, without a call: the array is
extensible (flags, as today at `array-tail-read-body.ts:131`); its prototype is `%Array.prototype%`,
whose prototype is `%Object.prototype%`, whose prototype is null; and both prototypes' `nextSeq` (the
counter that grows with every own-property creation) equal two realm globals recorded when their tables
were last scanned and held no index key. A changed counter triggers one rescan. About five loads and
four compares, against three hash lookups and a key string today. The same guard lets an out-of-range
read answer `undefined` directly.

**7. Literals.** A literal without elisions allocates the vector once at its final size and stores each
element with no key string, table or prototype check. One call carrying n values is not possible:
contracts have fixed signatures (`src/ir/runtime/ordinary-object-callables.ts:291`).

Unboxed number vectors are out of scope: a WasmGC array has one element type, so that is a second
subtype chosen from an element-kind fact of #7985. Small integers cost no allocation today (i31).

### Where it lives

| Layer | File | Change |
| --- | --- | --- |
| Runtime, new | `src/runtime/wasmgc/values/dense-array-bodies.ts` | create, fill (for R2), key classifier (for R3), element / store / length / append bodies |
| Runtime, new | `src/runtime/wasmgc/values/array-prototype-guard.ts` | the chain guard of point 6, one emitter |
| Runtime | `object-layouts.ts:61-75` `createOpenObjectSubtypeDeclaration` | one extra slot becomes a list of slots (wrappers and RegExp pass one) |
| Runtime | `vector-grow-store.ts:33` `buildVectorGrowStoreBody` | length and data field positions become resources: the existing grow policy serves the array, no second copy |
| Runtime | `realm-array-bodies.ts:103` `buildArrayCreateDefinition`, `:508` `buildArrayDefineDefinition` | length 0 is born dense; dense head for append and overwrite |
| Runtime | `array-tail-read-body.ts:31` `buildArrayTail`, `:174` `buildPushTail` | mode gains `element`, `store`, `length`; dense head; `verifyParent` is replaced by the guard |
| Runtime | `hinted-data-get.ts:19` `buildHintedDataGet` (its `rejectIdentityOnly` mask gains the array flag); `source-object-bodies.ts:224`, `:378`, `:527` (set, has, has-own) | dense arms of point 4 |
| Backend | `src/backend/wasmgc/resources/native-realm-arrays.ts:52`, `:132` | reserves and fills the type, the bodies and the two guard globals; holds the contract rows as `ARRAY_ELEMENT_ROWS` |
| Backend | `native-source-objects.ts:377-390`, `:1058-1069` | the three helper rows and `arrayTailBody` move to `native-realm-arrays.ts`, spread into `ROWS` like `COLLECTION_STORAGE_ROWS` (`:669`). The file is 1,517 lines today and shrinks |
| Contracts | `src/ir/runtime/ordinary-object-callables.ts:76-78`, `contracts/manifest.ts:454-456`, `:584-586`, `dynamic-value-kinds.ts:409` | three declarations next to the three existing ones |
| Legalization, new | `src/ir/program/array-element-forms.ts` | the three try-forms and `tryFirst`; sibling of `string-own-properties.ts` |
| Legalization | `dynamic-member-access.ts:267` `dynamicMemberRead`, `:394` `dynamicMemberWrite`, `:275` `constantRead`, `:432` `constantWrite` | call the forms for a Number key, a constant index and `length` |
| Legalization | `dynamic-array-like.ts:138-198`; `dynamic-array-pop.ts:54-65`, `dynamic-array-push.ts:79-87` | index helpers take a Number and try first; the two hand-written try sequences become `tryFirst` |
| Legalization | `dynamic-array-constructors.ts:67` `arrayOf` | literal of point 7 |

Session B's files are not edited by this lane. Requests, with the proposed split (B owns the table, its
gate and `findOwn`; this lane owns the array type, its bodies, contracts and legalization):

| # | B's file | Request |
| --- | --- | --- |
| R1 | `src/backend/wasmgc/program/native-realm.ts:549-553` | add `holdsArrays` to the conditions of `extensible: true`; today an array-only program gets a final `$Object` |
| R2 | `compact-records.ts:32-76`, `compact-record-storage.ts:105-157` | run the table gate whenever the realm has dense arrays, not only when a record site is selected; null and not a record: a materializer like `__materialize_record` installs an empty table, then calls this lane's fill |
| R3 | `src/runtime/wasmgc/values/object-key-bodies.ts:500-729` | `findOwn`, on the null edge: when this lane's classifier says the key is absent (named, or an index past `length`), answer null without materialising. A method lookup must not convert the array |
| R4 | `fused-property-read.ts` | an array receiver is a hint miss (the flag test of the hinted read) |
| R5 | `receiver-layout-bodies.ts:22-45`, `native-realm.ts:1092` | optional slot carrying the type, the fill and the classifier |
| R6 | none | keep one invariant: `nextSeq` grows on every own-property creation (the append guard reads it) |

### Soundness

Each hazard is a program in `tests/issue-7992-array-semantics.test.ts` (slice 1, green on today's main
first) and a test262 directory of the ES5 edition.

| Hazard | Why it is safe | test262 (files) |
| --- | --- | --- |
| Hole: `[1, , 3]`, `delete a[1]`, `a[9] = 1`, `a.length = 9`, `new Array(3)`; an inherited value shows through | no holes while dense; each converts or is born in table form | `language/expressions/array` (52), `built-ins/Array/length` (31), `language/expressions/delete` (69) |
| Index property, getter or setter on `Array.prototype` / `Object.prototype`, then `a[a.length] = v`, `push`, an out-of-range read | guard of point 6; a failed guard runs today's code | `Array/prototype/push` (24), `pop` (23), `indexOf/15.4.4.14-9-b-i-*` (29) |
| Getter, read-only or non-enumerable index; read-only `length` | non-default attribute converts before it is stored | `Object/defineProperty/15.2.3.6-4-*` (618), `defineProperties` (632), `push/set-length-array-length-is-non-writable.js` |
| `freeze`, `seal`, `preventExtensions` | freeze and seal redefine each key, which converts; append reads the flags | `Object/freeze` (53), `seal` (94), `preventExtensions` (40), `push/set-length-zero-array-is-frozen.js` |
| Named and near-index keys: `a.foo`, `a["01"]`, `a[-1]`, `a[1.5]`, `a[-0]`, `a["4294967295"]` | only an i31 key in range hits; a named own property converts | `tests/es5-standalone-array-nonindex-keys.test.ts` |
| Replacing or adding a method on `Array.prototype` | the method identity test before each helper is unchanged; the guard rescans once | `Array/prototype/*` (3,082 under `built-ins/Array`) |
| Borrowed method, array-like or String object receiver | not a `$DenseArray`: every form misses and today's code runs | `Array/prototype/indexOf` (201), `forEach` (190), `every` (218), `filter` (242) |
| Re-entry: a callback, getter or `valueOf` changes the array mid-algorithm or while a literal is built | no form caches the vector or the length across calls; a literal's element values are evaluated before its create call (`dynamicArrayLiteral`, `dynamic-array-constructors.ts:44`) | `forEach/15.4.4.18-7-b-*` (16), `concat` (69) |
| `null` and `undefined` elements, out-of-range reads | null is a miss, served by the generic read from the vector | `tests/issue-7992-array-semantics.test.ts` |
| An array as a prototype (`S.prototype = []`), `F.call([])` | a lookup through a dense parent goes through R3 or converts it; fresh-record initializers decline flagged objects (`fresh-ordinary-record-body.ts:36-46`) | same test file |
| Key order of `Object.keys`, `getOwnPropertyNames`, for-in | conversion inserts `length`, then indices in order, as creation does today | `Object/keys` (59), `getOwnPropertyNames` (45), `statements/for-in` (122) |
| Arrays made by the runtime: `JSON.parse`, `split`, a RegExp result with `index` and `input` | same create and define as a literal; a result with named properties converts at its first named define | `JSON/parse` (77), `String/prototype/split` (120), `RegExp/prototype/exec` (79) |
| A caller read `count` or `nextSeq`, then its table read converts | both already hold the converted values (invariant, point 1) | `Object/defineProperty` on arrays, as above |
| A table reader nobody listed | the gate converts (R2); without the gate a null table traps, it never misses | full ES5 run on the IR path |

### Slices

| # | Content | Needs | Result it reports |
| --- | --- | --- | --- |
| 1 | Micro-benchmark `benchmarks/prepared-array-micro.mjs` (fill by push, index sum, in-range store, push/pop stack, literal, `new Array(n)` fill, `indexOf`, `null` elements): Prepared against V8 against the ordinary pipeline's typed arrays. The hazard test file. No compiler change | nothing: startable today | the three-way table; the general prize as a number |
| 2 | The three try-forms over today's table (bodies generalised from `buildArrayTail`); `tryFirst`; index helpers of the eight algorithms | nothing | `__ir_number_toString_native` 51,360 → near 0 and the kind tests of those accesses gone (census) |
| 3a | `$DenseArray`, dense creation of empty arrays, fill, gate; every other path still converts on first touch | R1, R2, R5 | ES5 on the IR path unchanged with every empty array born dense; conversions per parse by cause |
| 3b | Dense heads and arms of points 4 and 6; a literal without elisions creates empty and appends through the define head | R3, R4 | `array-index-key` 119,499 and array `findOwn` 198,386 fall to the non-array remainder; allocations; conversions under 1 % of arrays created (target); paired wall time |
| 4 | Literal allocates once at its final size (point 7); runtime producers (`JSON.parse`, `split`, own names) create empty and append | 3b | literal and `JSON.parse` kernels of slice 1 |
| 5 | Native arms for the conversion causes that slice 3b counts highest (own keys, `length` truncation) | 3b | conversions per kernel |
| 6 | Retire what became unnecessary, each on a measurement: the per-push chain walk; the source-shape path `src/ir/array-tail-lowering.ts` once typed numbers (#7987) make `x[x.length - 1]` two calls | 3b, #7987 | entries of the 45,282 tail reads before and after |

Slice 3a is neutral, not slower: converting an empty array allocates what creation allocates today.
With #7991, a miss continues into its object-first guard; this issue adds no second guard emitter.

### Acceptance criteria

Correctness

- `tests/issue-7992-array-semantics.test.ts` and the existing `tests/prepared-array-pop.test.ts`,
  `tests/prepared-array-tail-read.test.ts`, `tests/es5-standalone-array-semantics*.test.ts`,
  `tests/es5-standalone-array-nonindex-keys.test.ts`, `tests/es5-array-new-filter-holes.test.ts` pass.
- `tests/dogfood/acorn-prepared-standalone-corpus.mjs`: 23 of 23 exact ASTs and 2 of 2 public APIs.
- test262 ES5 on the IR path: no test changes verdict (merge-queue gate).
- JS-environment output byte-identical: only the standalone realm and Prepared legalization change; the
  two shared helpers (`createOpenObjectSubtypeDeclaration`, `buildVectorGrowStoreBody`) emit the same
  code for their current callers, checked by `node scripts/equivalence-gate.mjs`.
- Two invariant tests: no function of this lane reads or writes `props`, a table or an entry through a
  `$DenseArray`; `nextSeq` grows on every creation path.

Performance, from `census-helpers/census.sh` on the slice's head and its base, one warm parse

- Slice 2: `__ir_number_toString_native` falls by the element accesses on arrays; expected below 1,000
  from 51,360 (estimate: the rest are other receivers).
- Slice 3b: `array-index-key` and array-caller `findOwn` each below 10 % of today's count; allocations
  down by at least 30,000; materializer entries below 1 % of `array-create` entries.
- The push, index, store and stack kernels of slice 1 faster on the Prepared path after slice 3b, no
  kernel slower; the target ratio to V8 is set from slice 1's table.
- Paired wall time of Acorn not slower in any slice.

Code quality

- No LOC or function budget grant. `native-source-objects.ts` (over the 1,500-line ceiling) shrinks.
- One body builder for all six array helpers, parameterised by mode; one `tryFirst`; one prototype
  guard. Deleted: `verifyParent`'s two lookups per push, the two hand-written try sequences, the
  per-element define loop for literals without elisions.
- New file names avoid `dense-array-plans.ts`, which exists for the ordinary pipeline's typed fills.
- Adversarial review verdict recorded in each PR body.

## Open questions

1. Will Session B take R1 to R6, and when? Slices 3a and 3b wait for them. Who: Session B.
2. A named own property converts the array; the child brief wanted it kept beside the vector, which is
   unsound without a side table (notes 3.1). Is conversion acceptable until slice 3b's cause count says
   otherwise? Who: lead.
3. A try-form is a call to a short function, not inline instructions: legalization has no struct test on
   a realm type. Do O4 and V8 inline it? Slice 2 measures; if not, an IR instruction is a separate
   issue. Who: lead, after slice 2.
4. Unboxed number vectors: worth a second subtype? Decided by slice 1's index-sum kernel against the
   ordinary pipeline's typed array, and by #7985's element-kind facts. Who: lead.
