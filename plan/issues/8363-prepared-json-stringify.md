---
id: 8363
title: "Prepared JSON.stringify: a shared serializer over the dynamic carrier"
status: done
created: 2026-12-21
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7354, 7771, 7777, 8142]
assignee: "ttraenkler/claude-es5"
# The realm's contract table (`ROWS`) is the one place a `js.object.*` row can
# live; the json-quote row (eight lines and an import, 2026-12-21) delegates to
# the shared quote body.
loc-budget-allow:
  - src/backend/wasmgc/resources/native-source-objects.ts
---

# Prepared JSON.stringify

## Problem

On the Prepared whole-program path (`TEST262_COMPILER_PATH=ir`, standalone)
`JSON.stringify(v)` is lowered by from-ast to `dyn.json_stringify`, which the
dynamic-value legalization has no arm for: the unit aborts with
`dynamic operation dyn.json_stringify has no Prepared intrinsic`. The test262
harness's `assert.js` reaches it from `formatIdentityFreeValue` (every
`assert.sameValue` failure message of a string operand), so the five ES5
harness self-tests `test/harness/assert-false.js`, `assert-notsamevalue-nan.js`,
`assert-obj.js`, `assert-samevalue-objects.js` and `assert-samevalue-zeros.js`
fail. `JSON.stringify` called through a value (`var s = JSON.stringify`) has no
rung either. The legacy codec (`json-codec-native.ts`) walks legacy object
layouts and is not reusable over the realm's objects; only its string quoting
(`buildJsonQuoteStringDefinition`, `json-bodies.ts`) is layout-independent.

## Implementation Plan

Written before code; the target structure follows the shared-helper precedent
of `Array.prototype.toString` (#8142, `dynamic-array-join.ts`) and the
realm-object rung of `JSON.parse` (#7771).

### Where the change lives

| Concern | Module |
| --- | --- |
| The serializer algorithm (ES5 15.12.3 Str/JO/JA without replacer and gap) and its two entry points | new `src/ir/program/dynamic-json-stringify.ts` |
| The shared helper symbol and its lifted function's name and parameters | `src/ir/program/to-primitive-variants.ts` (table entry) |
| Lifting with more than one parameter | `src/ir/objects/to-primitive-helpers.ts` (pass the entry's `params`) |
| The `dyn.json_stringify` arm and the helper's algorithm registration | `src/ir/program/dynamic-value-legalization.ts` |
| The `JSON.stringify` rung (a call through a value) | `src/ir/program/dynamic-prototype-methods.ts` (`REALM_OBJECT_ALGORITHMS`) |
| Shared-helper owner for a program that reads `JSON` | `src/ir/dynamic/source-dynamic-contracts.ts` (`toPrimitiveOwner`) |
| The realm contract `js.object.json-quote` (`[externref] -> [externref]`) | `src/ir/runtime/contracts/manifest.ts`, `src/ir/runtime/ordinary-object-callables.ts` |
| Its native row | `src/backend/wasmgc/resources/native-source-objects.ts`, one row delegating to a named-locals adapter of `buildJsonQuoteStringDefinition` in `src/runtime/wasmgc/values/json-bodies.ts` |
| Regression test | `tests/issue-8363-prepared-json-stringify.test.ts` |

### Algorithm

One lifted function `__json_serialize(value, key, stack) -> carrier`
(`JSON_SERIALIZE_HELPER`), whose body the legalization writes once per
program, so nested containers recurse through an ordinary call:

1. An object (`holdsObject`): Get `toJSON`; where callable, `value` becomes
   `Call(toJSON, value, [key])` (`getNamed`, `callbackCall`).
2. Where the program holds wrappers: a Number, String or Boolean object is its
   primitive (`js.object.wrapper-data`, the `objectTagOf` pattern; ToNumber and
   ToString through `b.toNumber`/`b.stringOf`).
3. A kind chain over the value: `null` → `"null"`; boolean → its ToString;
   string → `js.object.json-quote`; number → ToString where finite, else
   `"null"`; bigint → the realm's TypeError; `undefined`, function and symbol →
   `undefined`; object → cycle check against `stack` (a realm array; a hit is
   the realm's TypeError), push, JA where the Array brand holds
   (`arrayBrandOfKind`, tested at run time whatever families the program's
   object model lists: a `split` answers a realm array the model does not),
   else JO over `js.object.own-enumerable-names`, pop. The stack is written
   through the ordinary define and `length` set, not the array tail fast paths,
   which answer a miss without mutating once a program puts an index on
   `Array.prototype`. JA and JO accumulate in a carrier slot
   (`startText`/`appendText`, as `joinElements` does).

Entry points: the rung answers the helper's carrier for a call whose replacer
and space are `undefined` (a replacer or space is the run-time abort, the
algorithms' convention for an unsupported form); the `dyn.json_stringify` arm
(string result) answers `js.value.as_string` of the carrier and aborts at run
time for an `undefined` result (the legacy codec answers `"null"` there, which
is wrong and not reproduced).

### What it reuses, what it removes

- Reuses `buildJsonQuoteStringDefinition` unchanged for quoting (no second
  quoting routine), `getNamed`/`callbackCall`/`typeErrorAnswer`,
  `lengthOfArrayLike`/`getIndex`/`emptyArray`/`createDataElement`,
  `ownKeyList`, `arrayBrandOfKind`, `indexLoop`, `startText`/`appendText`, and
  the shared helper lifting of #7777/#8142.
- Generalizes `sharedConversionFunction` from an if-chain into one table whose
  entries carry the lifted function's parameter names, and
  `sharedConversionCall` to an argument list (five existing call sites
  updated); no second lifting mechanism.
- Removes nothing: the legacy `dyn.json_stringify` lowering stays for the gc
  lane (byte-identical output).

### Acceptance criteria

- Correctness: the five harness files pass on the Prepared path; no file of
  `test/harness` or `test/built-ins/JSON/stringify` that passed on the baseline
  run fails after; the regression test agrees with node on strings with escapes
  and lone surrogates, numbers (-0, NaN, Infinity), nested arrays and objects,
  omitted `undefined`/function members versus `null` elements, `toJSON` with
  its key, wrappers, and the TypeError of a cycle.
- Code quality: one new module for the algorithm, no duplicated quoting or
  lifting, no arm that differs from its sibling only by a name, every function
  under the func budget; `native-source-objects.ts` grows by one row and its
  import (the grant above); the ordinary pipeline's output byte-identical
  (probe programs compiled on the base and on the branch).

### Measured baseline

Scoped Prepared run (`TEST262_COMPILER_PATH=ir`, standalone, QuickJS oracle,
`COMPILER_POOL_SIZE=2`) on this branch's base `ff5b260c18` (main,
2026-12-21), `benchmarks/results/jsonbase-results-jsonbase.jsonl`:

| Set | Files | Pass | Fail | Compile error | Compile timeout |
| --- | --- | --- | --- | --- | --- |
| The five harness targets | 5 | 0 | 5 | 0 | 0 |
| `test/harness`, ES5 files | 98 | 33 | 13 | 22 | 30 |
| `test/built-ins/JSON/stringify`, all files (none is ES5) | 66 | 2 | 35 | 25 | 4 |

All five targets fail with `dynamic operation dyn.json_stringify has no
Prepared intrinsic [in formatIdentityFreeValue()]`. The compile timeouts are
load-dependent (the box ran ~6 lanes); the after run re-checks every
pass → non-pass file alone.

## Results

Same scoped Prepared run on the final branch head (2026-12-22, one compiler
worker, in batches the OOM killer let through; the rows merged into
`benchmarks/results/jsonfinal-results-jsonfinal.jsonl`), against the baseline
above:

| Set | Files | Pass before → after | Fail | Compile error | Compile timeout |
| --- | --- | --- | --- | --- | --- |
| The five harness targets | 5 | 0 → **5** | 0 | 0 | 0 |
| `test/harness`, ES5 files | 98 | 33 → **58** | 9 | 22 | 9 |
| `test/built-ins/JSON/stringify`, all files | 66 | 2 → **10** | 40 | 16 | 0 |

- Newly passing (33 files): the five targets, twelve `propertyhelper-*` and
  seven `verifyProperty-*` harness self-tests and `proxytrapshelper-overrides.js`
  (their failure messages quote a string through `JSON.stringify`), and eight
  JSON.stringify files (`length`, `name`, `prop-desc`, `property-order`, the four
  cycle TypeError files).
- Pass → non-pass against the baseline: none. Two files that passed in an
  earlier run of this branch (`verifyProperty-noproperty.js`,
  `verifyProperty-restore-accessor.js`) hit the compile timeout in the final run
  on a box at load ~25 and pass when run alone (`jsonre2`, `jsonre3` result
  files); the nine remaining timeouts were timeouts or errors on the baseline
  too.
- `tests/issue-8363-prepared-json-stringify.test.ts` agrees with node on
  strings with escapes and a lone surrogate, -0/NaN/Infinity, nested containers,
  omitted members and `null` elements, quoted keys and key order, `toJSON` with
  its key, wrappers, the cycle TypeError and a shared reference; the replacer
  form and a one-argument call without a JSON text abort at run time with their
  reasons.
- Ordinary standalone pipeline unchanged: two probe programs compiled with the
  CLI on the base worktree and on this branch are byte-identical (`.wasm`,
  `.wat`, `.imports.js`).
- Adversarial review (fresh-context review agent on the diff, high effort):
  two findings, both confirmed by a failing case before the fix and covered by
  the regression test since. (1) The stack of open containers was pushed and
  popped through `js.object.try-array-push-one`/`try-array-pop`, whose fast
  paths answer a miss without mutating once `Array.prototype` carries an index
  property, so a cycle recursed until the Wasm stack overflowed instead of
  throwing; the stack is now written through `createDataElement` and a set of
  `length`. (2) The JA arm was written only for a program whose object model
  lists the array family, which a `String.prototype.split` result does not join;
  the Array brand is now tested at run time for every object. A second pass on
  the fixed diff found nothing.

### Second review (2026-12-22, fresh-context reviewer on the PR diff and this plan)

Six findings, each fixed on the branch:

- F1 (major): the built-in `Date.prototype.toJSON` went through the closure
  dispatcher, whose realm function object has no body, so `JSON.stringify(new
  Date(0))` trapped with an undiagnosed `unreachable`. `throughToJson` now
  tests the method's identity against `%Date.prototype.toJSON%`
  (`identityTest`, as `dynamic-array-join.ts` does for `toLocaleString`) where
  the program holds Dates, and answers the named run-time abort
  `JSON.stringify of a Date needs Date.prototype.toISOString`; the regression
  test pins it at the root and nested. Serializing a Date is listed under "Not
  done".
- F2 (major): `unwrapped` repeated the wrapper-data kind chain of `objectTagOf`
  (and `numberDecimalFormat.readWrapper` a third, partial copy). One helper,
  `wrapperKindChain` in `dynamic-realm-calls.ts` (next to `isStringObject`,
  the other reader of `js.object.wrapper-data`), owns the absent constant, the
  selector call, the admitted slots and the kind chain; all three call it.
- F3 (minor): `JSON.stringify(v, null)` and `(v, null, null)` aborted; ES5
  §15.12.3 applies neither a `null` replacer nor a `null` space. The rung admits
  `null` with `undefined`; the agreement test covers both forms and the abort
  test uses a function replacer.
- F4 (minor): `buildJsonQuoteDefinition` dropped a local's `count`; the locals
  are now expanded by count.
- F5 (minor): the accumulator's `literal` shadowed the module's; `append` now
  takes a constant too. `unwrapped` no longer aliases the value to narrow its
  kind: `toNumber` is typed as the `Conversion` it is and takes `held` like
  `stringOf`. One fresh-id idiom per function; `element` and `property` are
  module-level siblings of `opened`, with comments that say what the spec
  distinguishes (a `null` element keeps an array's positions, a property is
  left out).
- F6 (minor): the branch was behind main; merged at `cf1d8e8887`, and every
  gate re-run against that tip.

Runs on the merged head `c70a6544a4` (2026-12-22, Prepared path, standalone,
QuickJS oracle, `COMPILER_POOL_SIZE=2`):

| Set | Files | Pass | Fail | Compile error | Compile timeout | Result file |
| --- | --- | --- | --- | --- | --- | --- |
| The target files above (`test/harness` ES5 60, `JSON/stringify` 10 pass) | 164 | 70 | 50 | 44 | 0 | `r8363target-results-r8363target.jsonl` |
| Neighbours of the shared chain: `Object.prototype.toString`, `Number.prototype` `toFixed`/`toExponential`/`toPrecision`/`toLocaleString`, `Array.prototype` `join`/`toString`, `Date.prototype.toJSON` | 140 | 84 | 26 | 30 | 0 | `r8363neigh-results-r8363neigh.jsonl` |

Pass → non-pass: none, for the targets against the baseline above (35 → 70
pass), for the neighbours against main `cf1d8e8887` (the 56 files that do not
pass were re-run on main's sources and none passes there,
`r8363neighnpbase-results-r8363neighnpbase.jsonl`).

### Third review (2026-12-22, delta review of head `f874499acb`)

- Major, fixed: a program with a `Symbol` binding of its own that contains a
  dynamic `JSON.stringify`, or reads it as a value, was refused whole at compile
  time where main compiled it. Traced, not only read: the serializer converts
  objects (ToNumber of a `length`, ToString of a wrapper), and `toPrimitive`
  refuses in such a program (`namesUnheldSymbol`). The refusal was raised while
  legalizing the lifted `__json_serialize` or the realm's built-in caller,
  which no source function owns, so no abort body could absorb it. Now
  `dynamicJsonStringify` refuses at the call, so the calling function owns the
  refusal as on main, and `heldBuiltinRungs` holds no `JSON.stringify` rung in
  such a program, which leaves main's run-time abort. `concat`'s guard in
  `source-plain-objects.ts` (dropping the name from `methodValues`) uses the
  same predicate but would not be enough here: it covers a value, not a method
  call at top level on a branch the program does not take. The regression test
  holds four programs, each refused before the fix.
- Minor, not built: `JSON.stringify` with a literal replacer or space, in a
  program without a function value, was a compile-time refusal on main and is a
  named run-time abort here. The kind lattice does not know better at the rung:
  for `JSON.stringify({ a: 1 }, null, 2)`, `(v, ["a"])` and `(v, null, "")`,
  `kindsOf` answers every admitted kind for each argument (printed at the rung,
  2026-12-22), so a test of `known === false` never fires.
- Other built-ins: 35 language and built-in features (closures, classes,
  generators, promises, Proxy, Reflect, typed arrays, BigInt, Symbol, Map, Set,
  Date, `with`, `eval`, …), each with a dead `JSON.stringify(v)` and with
  `JSON.stringify` read as a value, plus the reviewer's 78 programs and 29
  guarded and own-`Symbol` forms: 177 programs on main `c95e8af6e9` and on the
  fix. Every program main ran correctly runs correctly here. The PR adds one
  rung, `JSON.stringify`, and no other method or condition was found that
  refuses a program whole for this reason.

The target and neighbour sets (2026-12-22, settings as above), run on the fix
over main `c95e8af6e9` (`r8363targetsym-…`, `r8363neighsym-…`) and again on the
merge of main `8ec4acb6cb` (`r8363targetmrg-results-r8363targetmrg.jsonl`,
`r8363neighmrg-results-r8363neighmrg.jsonl`): 70 of 164 and 84 of 140 pass both
times, each file with the verdict of the runs above.

## Not done

- Serializing a Date: the realm's `Date.prototype.toJSON` and `toISOString`
  have no native body (the legacy `__date_iso_string` helper,
  `codegen/expressions/builtins.ts`, is written against a `CodegenContext`,
  not as a realm row). `JSON.stringify` of a Date is the named run-time abort
  above; a `js.object.date-iso` row next to `js.object.date-time` would lift it
  (follow-up).
- from-ast defers `JSON.stringify(v)` whose operand the checker types (a
  string literal, an array or object literal variable), so only a dynamic
  operand reaches the new arm; most `test/built-ins/JSON/stringify` files pass
  literal operands. Widening the from-ast admission touches the ordinary
  pipeline and needs its own issue.
- A replacer or space other than `undefined`/`null` is the run-time abort.
