---
id: 8327
title: "Preserve JavaScript function source for computed function keys"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8159, 7354, 7777]
assignee: "ttraenkler/codex"
# 2026-12-21 (review round): program-source.ts +2 wires the one-line `dropUnreadSourceText` pass into the driver
# (the pass lives in src/ir/program/function-source-retention.ts); select.ts +1 imports `privateMemberMangledName`
# from its new module in place of the deleted identity.ts shim. Neither growth has a smaller home.
loc-budget-allow:
  - src/ir/prepared-program/program-source.ts
  - src/legacy/ir-bridge/selection/select.ts
---

# Preserve source text for function expressions, declarations and arrow functions

On main 1aec7901c6d8 all 12 ES2015 cases that directly create functions in computed class keys are refused. Assigning the closure to the enclosing initializer and routing String through the function carrier exposes a second failure. OrdinaryToPrimitive cannot recover the source when it reaches the default function conversion.

Store exact JavaScript text in an immutable private WasmGC field. Check the carrier before reading it and use the original conversion order so user methods and exceptions take precedence. Keep the existing refusal for complex key scopes and async functions. Decline a class-only file without a startup unit. Do not invent text for a bound function or expose typed syntax to JavaScript.

## Implementation Plan

Written after the first review round (2026-12-21); the structure below is the one the PR lands.

**Modules.**

- `src/ir/functions/function-object-lowering.ts`: `retainedSourceText(fn)`, the one predicate for "which function keeps its text" (expression, arrow, declaration of a JavaScript file, sliced after `export`/`default`), and the `init-source-function` arm of `emitFunctionObjectInit` beside the ASCII-identity arm.
- `src/ir/program/function-source-retention.ts` (new): the program pass that drops every unread text. Legalization writes Function.prototype.toString as a `js.object.source-text` call; a program without one has its `init-source-function` calls rewritten to `init-function` (`retarget-calls.ts`, generalised from retargeting to rewriting a call), so the text constants die in DCE and the realm reserves no bag.
- `src/ir/program/dynamic-value-chains.ts`: the `sourceText` arm reads `js.object.source-text` and branches on its null answer; the gate for a program that may delete Function.prototype.toString has its own reason.
- `src/ir/objects/source-plain-objects.ts`, `dynamic-value-kinds.ts`: the program fact `deletesToString` (a `delete` under the key `toString` or an unspelled key), beside `deletes`.
- `src/ir/classes/class-definition-expressions.ts` (`directFunctionKey`), `src/ir/identity.ts` (`processClass` owns a direct key function under the enclosing initializer; the startup fact is an explicit argument), `src/ir/classes/prepared-class-refusals.ts` (the refusal reads the inventory's owner of the key function, not a second startup computation).
- `src/ir/unit-names.ts` (new): the inventory's display and legacy-match names, moved out of `identity.ts` as a leaf module; no shim.
- Backend: `src/backend/wasmgc/resources/native-source-function-rows.ts` owns the four function-object rows and `sourceFunctionInit`, taking only operands from `native-source-objects.ts` (the `descriptorReaders` pattern); `native-realm.ts` reserves the `$SourceFunctionBag` slot subtype like its two siblings; `src/runtime/wasmgc/values/source-function-object-bodies.ts` has one `sourceTextBody` that answers null without a bag.

**Reuse and duplicates removed.** One runtime feature (`js.object.source-text`) instead of a has/get pair; `retargetCalls` reimplemented on `rewriteCalls`; three bag reservations folded into one `slotBag` helper; `directFunctionKey` and the member refusal no longer re-test what `evaluatedKey` returned; the JavaScriptFile condition lives only in `retainedSourceText`.

**Acceptance.**

- Correctness: the 10 agreement cases and 4 abort cases of `tests/issue-8327-function-key-source.test.ts`; the 7 target files below pass on the IR path; no neighbour file loses its verdict.
- Code quality: no function over 300 lines, no file over its base size without a dated grant above, every helper has one home and the review below records no open finding.

## Verification

Compare standalone WasmGC IR on the same Test262 revision b363f29d3c43. Check direct class keys, object literal keys, preserved whitespace and comments, overwritten conversion methods, exceptions, deletion, loose equality and ordering.

The first measurement ("150-file selection", 101 → 118) was taken on an unrecorded selection and cannot be re-run; it is replaced by the measurement below.

**Selection.** `scripts/test262-8327-function-source-manifest.txt`: 453 files, every test262 file in the directories of the 7 targets this lane claims (`test/built-ins/RegExp/prototype/exec`, `.../RegExp/prototype/test`, `.../String/prototype/slice`, `.../String/prototype/substring`, `.../String/prototype/trim`, `test/harness`). The targets, all ES5 and all failing on main because `String(f)` or `f + ""` reaches a function's `toString`:

- `test/built-ins/RegExp/prototype/exec/S15.10.6.2_A1_T9.js`
- `test/built-ins/RegExp/prototype/test/S15.10.6.3_A1_T9.js`
- `test/built-ins/String/prototype/slice/S15.5.4.13_A1_T5.js`
- `test/built-ins/String/prototype/substring/S15.5.4.15_A1_T5.js`
- `test/built-ins/String/prototype/trim/15.5.4.20-2-46.js`
- `test/harness/compare-array-arraylike.js`
- `test/harness/compare-array-falsy-arguments.js`

Run: `TEST262_TARGET=standalone TEST262_CHUNK_INDEX=0 TEST262_CHUNK_TOTAL=1 TEST262_COMPILER_PATH=ir TEST262_PATH_FILTER_FILE=scripts/test262-8327-function-source-manifest.txt npx vitest run tests/test262-chunk-dynamic.test.ts` (results in `benchmarks/results/<prefix>-results-*.jsonl`, status per file).

**Results** (2026-12-22, both runs on this box, default compile timeout; `fnsrc-before` at main f7a235c5be, `fnsrc-after` at the PR head merged with main 00ff8cef27):

| run | pass | fail | compile_error | compile_timeout |
| --- | ---: | ---: | ---: | ---: |
| base | 353 | 22 | 33 | 45 |
| PR | 355 | 12 | 33 | 53 |
| PR, the 8 new timeouts re-run alone | 360 | 15 | 33 | 45 |
| PR merged with main c5609537b1 (2026-12-22, `fnsrc-after2`) | 328 | 12 | 33 | 80 |
| PR merged with main c5609537b1, the 35 new timeouts re-run alone (`fnsrc-recheck2`, `fnsrc-recheck3`) | 360 | 15 | 33 | 45 |

Transitions: the 7 targets fail → pass; 8 files pass/fail → compile_timeout under the box's load (load average above 20), each of which re-run alone with a 180 s compile timeout kept its base verdict (5 pass, 3 fail: the three `asyncHelpers-asyncTest-*` files fail on base too). No pass → non-pass. The run after the second merge of main (c5609537b1, load average 17 to 32 from other lanes) repeats the picture: the same 7 fail → pass, 35 files pass/fail → compile_timeout, each of which re-run alone (180 s compile timeout) kept its base verdict (32 pass, the 3 `asyncHelpers-asyncTest-*` fail). No pass → non-pass.

**Binary size** (Prepared standalone path, `test.js` script options, bytes; probe sources in the review record of PR #8394):

| program | main f7a235c5be | PR c49d3d5140 | PR after review |
| --- | ---: | ---: | ---: |
| q36: test262 harness (assert, sta, propertyHelper, compareArray) + `var out = String(1)` | 298,015 | 334,033 | 298,015 |
| p22: `delete o.a; String(f)` | 44,274 (abort) | 44,328 (abort) | 44,490 (returns `function(){}`) |
| p47: `String(f.bind(null))` | 48,129 (abort) | 48,785 (abort) | 48,681 (abort) |

Re-measured at the head merged with main c5609537b1 (2026-12-22, `.tmp/fnsrc-measure.mts`): q36 298,135 B, the same as main c5609537b1 measured in the same session (298,135 B; main 00ff8cef27: 298,015 B); p22 44,030 B returning `function(){}` (main c5609537b1: 43,751 B, abort); p47 48,681 B (abort, bound function; main c5609537b1: 48,129 B). q37 (q36's harness + `String(f)`) aborts with the deletion reason, as `propertyHelper.js` deletes under an unspelled key (`delete obj[name]`).

q36 reads no function's text, so after the review its function objects carry none and its size is main's. p22 keeps the text it reads. p47's program still creates the source closure with its text (the bound function is converted, not the closure); the bag the realm reserves for it is the cost.
