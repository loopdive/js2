---
id: 7717
title: "Prepared path: run-time-index arguments reads (declaration and function-expression frames)"
status: done
completed: 2026-12-03
created: 2026-12-03
updated: 2026-12-03
priority: high
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
related: [7681, 7684]
---

# Prepared path: run-time-index `arguments[k]` reads

## Problem (measured)

The remaining slice of #7681. acorn's `Parser.extend` (script form, line 662:
`var plugins = [], len = arguments.length; while (len--) plugins[len] = arguments[len]`)
compiles to an abort body "arguments object beyond arguments.length"; the same
body as a top-level declaration called over arity refuses the whole program
("call to extend has 2 args, expected 0"). Facts below were measured on main
`7bea8b74` (2026-12-02).

## Implementation Plan

### Facts (Prepared entry, standalone)
- FE (0 formals) `while (len--) p[len] = arguments[len]`, sloppy or strict: abort body "arguments object beyond arguments.length".
- FE with formals `function (a) { a = 7; return arguments[i] }` sloppy/strict: same abort. FE computed write: same abort.
- FE LITERAL `arguments[1]`: same abort (literalArgumentIndex only accepts FunctionDeclaration).
- FE reading only `arguments.length`: OK.
- FE `Array.prototype.slice.call(arguments)`, `g(arguments)`: same abort (OUT of scope).
- Decl, 0 formals, over-arity call `extend(1, 2)`: program refusal "call to extend has 2 args, expected 0" (also strict decl, sloppy f(a) over arity, computed write, slice.call).
- Decl f(a, b) exact/under arity with `arguments[i]`: same abort.
- Decl literal `arguments[1]` over arity, `arguments.length` over arity: OK.

Root causes: `argumentsUsePlan` (src/ir/analysis/ast-scope.ts ~357) marks every non-literal key `use = "other"`; `literalArgumentIndex` (~403) accepts only FunctionDeclaration. Shape A: `refuseArgumentsObjectUse` (src/ir/arguments-object.ts) → abort body; the closure path (from-ast.ts ~16647, lowerClosureExpressionWithSignature) builds only `{ count }` and only when `readsOwnArgumentsLength` (FE with "length" use). Shape B: `directCallArityPlan` (src/ir/direct-call-arity.ts ~59) returns null for `over && use === "other"` → refusal at from-ast.ts ~7835. The count protocol is complete (publish-extras:N, dispatcher/apply-vector/method publish extras); nothing plans a run-time-index read.

### Yield (grep counts)
acorn: 1 abort body (Parser.extend; off the M1 parse path). test262 ES5: 1 in-scope file (language/types/list/S8.8_A2_T3.js, refused today "call to __mFunc has 6 args, expected 0"); S13_A11_T3/T4 need delete (out); 6 files need slice.call/apply(arguments) (out; follow-up "arguments as a value").

### Scope
IN: read-only `arguments[k]` with a run-time key, sloppy or strict, simple unique formals, in a FunctionDeclaration (any arity) and a FunctionExpression (dispatcher, method, typed closure call). Literal `arguments[n]` reads in FEs come free (same frame).
STAY refusal/abort, reason unchanged, refused at lowering entry: computed write/delete/++/compound; computed read + any literal write/delete in the same function; any write/delete in an FE (mapped write needs functionMutations, decl-only); arguments as a value (slice.call, g(arguments), for-in, apply); a read inside a nested arrow/function; decls nested in functions; unknown strictness.
Run-time abort (js.value.unsupported, like checkedMissingArgument): a key that is not a Number at run time ("1", "length"); a missing index that Object.prototype has.

### Design — read of key k
1. k as f64: f64/i32 directly; dynamic → `emitTagTest(k, NumberF64)` then `emitDynToNumber`, else run-time abort; other concrete types → demoteToLegacy.
2. `idx = emitVecIndex(k, false, …)` (array-element-lowering.ts ~570), reused as is: -1 for non-array-index.
3. idx >= 0 && f64(idx) < count (supplied): idx == j < formals → `suppliedPosition(j)` (today's literal arm: strict incoming[j]; sloppy mapped binding via the same `parameter()` callback + resolveName check), a chain of `formals` emitIfElseValue; else `js.closure.argument(extrasVector, f64(idx) - formals)` (reuses the built-in caller's `argument` callable; same carrier as __extra_args; undefined past end).
4. else (missing) → `checkedMissingArgument`, keyed by the boxed number.
The extras vector is non-null whenever a read reaches it (idx in [formals, count)): every publisher reporting more than formals publishes extras; typed closure calls refuse over arity (from-ast ~7997); the direct over-arity call with publishExtras=false is closed by change 4.

### Changes
1. ast-scope.ts: split `literalArgumentIndex` into `argumentElementKey(access, fn): number | "computed" | undefined` + simple-formals predicate (receiver/callee-position/nesting/unique-formal checks stay in one place); owners FunctionDeclaration | FunctionExpression; `ArgumentsUsePlan.computedReads: boolean`; computed key in read position → "indexed"; after the walk → "other" if computedReads with writes/deletes, or an FE has any write/delete. Rename `readsOwnArgumentsLength` → `readsOwnArgumentsEntry` (FE with "length" or "indexed"), feeding the program-wide flag (source-dynamic-contracts.ts ~561, so typed closure calls publish argc to an indexed FE) and from-ast ~16240.
2. arguments-object.ts (199 lines; target ≤ 290): frame owner widened; `extrasVector` taken in the prologue via new callable `js.closure.extras-vector`, only when computedReads, BEFORE the count (reading the count clears __extra_args); extract `suppliedPosition`/`missingPosition` from `indexedArgumentAccess` (which must get shorter); `checkedMissingArgument` takes the key as IrValueId (literal caller passes the same string const as today → same bytes); add `computedArgumentRead` next to `indexedArgumentAccess`; `plannedArgumentIndex` → `plannedArgumentRead(expr, frame): number | ComputedReads | undefined` (as built; the plan said `"computed"`) (also used by the undefined-compare guard from-ast ~15558); factor the js.value.unsupported box into one helper; `functionArgumentsFrame` drops its isFunctionDeclaration guard.
3. from-ast.ts: lowerFunction (~2075) unchanged behaviour (decls); lowerClosureExpressionWithSignature (~16647) calls functionArgumentsFrame(expr, incoming, {unselected, functionCodeStrict, resolver}, builder) then the count, replacing the inline `{ count }`; option `readsArgumentsLength` → `readsArgumentsEntry` (promise-delay-lowering.ts ~73); `lowerIndexedArgument` (~6893) dispatches to the computed arm.
4. direct-call-arity.ts ~59: `publishExtras = over && use === "indexed" && (extras.size > 0 || computedReads)`.
5. New callable `js.closure.extras-vector` () -> externref, body `global.get __extra_args; extern.convert_any`, next to `argument-extra` in the same shape in: ir/core/closure-invocation-callables.ts, ir/runtime/closure-invocation-callables.ts (FIXED table), ir/runtime/contracts/manifest.ts, ir/program/native-invocation-requirements.ts, backend/wasmgc/resources/native-invocation.ts, body in runtime/wasmgc/values/closure-invocation-bodies.ts. Verify using `argument` does not pull in install-builtin-caller.

Duplicates removed: FE/decl frame split; closure path's private count frame; second strict/mapped/missing read logic; two js.value.unsupported box sites. Kept on purpose: literal extras keep `argument-extra(i32)` (folding changes Prepared bytes of existing programs; follow-up).

### Bytes
gc/JS host byte-identical (ordinary selector only checks === "none"/"length", select.ts ~3016/3056; new emission gated by unselected / dynamic-closure lane) — prove with byte-diff-corpus. Prepared bytes change only for programs with an indexed FE, a computed read, or an over-arity direct call to a decl with computed reads.

### Tests (new file, model tests/issue-7562-prepared-arguments.test.ts)
agreesWithNode (batched, runnerOptions()): acorn extend as FE and as decl called over arity; S8.8_A2_T3 body; reassigned formal (strict original, sloppy current); out-of-range keys, 1.5, -1, -0, 2**32; via f.call, f.apply(null,[1,2,3]), o.m(1,2,3); typed closure call f(5); recursive call between entry and read; decl under/at/over arity.
abortsAtRunTime: key "1"; Object.prototype[5] = 1 with argument 5 missing.
Reason unchanged: computed write, computed delete, slice.call(arguments), g(arguments), read in nested arrow, literal write + computed read.
Re-run tests/issue-7562-prepared-arguments.test.ts, tests/arguments-object.test.ts, check:ir-fallbacks.

### Code-quality acceptance
No new module; read logic only in arguments-object.ts, classification only in argumentsUsePlan; strict/mapped/missing decided once (one checkedMissingArgument; computed and literal arms share suppliedPosition/missingPosition); indexedArgumentAccess shrinks; no budget grant; new callable laid out like argument-extra everywhere; no defensive re-checks.

### Risks
Take the extras vector before emitDynArgumentsLength (it clears __extra_args). Direct eval classified as the literal path does today (not re-examined).

## Review fixes (2026-12-03)

- A key on the `i32` carrier demotes ("a computed arguments key must be a number or a dynamic value"): a JS boolean
  shares it (`arguments[a > b]` names property "true"), and per `boolean-brand.ts` an unbranded `i32` is unknown, so
  no `i32` is provably a Number. A dynamic boolean key takes the run-time abort (not a Number). Only an `f64` key
  takes the number path.
- `suppliedPosition` (mapped binding or entry value, with the resolveName check) is the one strict/mapped decision,
  shared by the literal and computed arms; `mappedParameter` folded into it. `entryCount` only checks the count; the
  computed arm checks its formals are dynamic once at frame build, the literal arm checks its own entry.
- The extras vector lives in `indexed.computed: { extrasVector }`; `plannedArgumentRead` returns that record for a
  computed key, so no non-null assertion is needed. Callable renamed `js.closure.extras-vector`; resolver flag
  renamed `closuresReadArgumentsEntry`.
- A nested declaration keeps its asymmetric rule (literal reads "indexed", computed "other"): both shapes abort in
  the lifted closure, which builds no frame; the rule keeps each one's pre-#7717 output.

## Release review fixes (2026-12-03)

- **Over-arity call to a callee whose body is its abort** (`k(4, 5)` where `k` reads `arguments['1']`, or a nested
  declaration's read makes `k` abort) failed the whole compile with "physical setup cannot be materialized … intrinsic
  callable js.closure.publish-extras:1 … the plan cannot reserve". Cause, older than this issue (the literal-extras
  case failed the same way on main): `planNativeSourceClosureRequirements`
  (`src/ir/program/native-source-closure-requirements.ts`) builds the invocation requirements of a program without
  source closures only when it holds a count-protocol call, and its list named `arguments-length` and `publish-argc`
  but not `publish-extras`. A kept callee's own `arguments-length` read satisfied it; an aborted callee leaves only
  the caller's `publish-extras`, so nothing reserved it. Fix: `publish-extras` joins the list. The publication is the
  call site's, emitted whatever the callee does, so reserving it with the call (not the callee's reader) is the right
  owner; refusing at the call site instead would need the callee's selection outcome at the caller's lowering, which
  the lowering does not have. Every program this changes failed to compile before, so no existing output changes. The
  four review repros and the pre-existing literal case now compile, each callee to its run-time abort.
- `arguments-object.ts` split by concern: the entry frame and `arguments.length` stay (128 lines); element reads
  (`plannedArgumentRead`, `indexedArgumentAccess`, the computed arm and their helpers) move to
  `arguments-element-read.ts` (217 lines), which imports the frame.
- The entry sequence (frame, then `count = emitDynArgumentsLength`) stays at its two callers: a declaration reads the
  count only after its binding-pattern parameter preamble, so taking it inside `functionArgumentsFrame` would reorder
  instructions of existing output. The ordering contract is stated at `functionArgumentsFrame` instead.
- Verified: the three test files 82/82 (`issue-7717` gains the demoted-callee rows); `check:ir-fallbacks` OK; vs
  merge-base `c091df9b`, `byte-diff-corpus --corpus sample` IDENTICAL (2226) and `check:prepared-bytes` 804/804 rows
  identical.

## Result (2026-12-03)

- Shape A (acorn `Parser.extend` as a method) and shape B (declaration called
  over arity) run on the Prepared standalone path; S8.8_A2_T3's function agrees
  with node. A boolean key (i32 carrier) demotes; a non-Number dynamic key is the
  run-time abort.
- Tests: `issue-7717-prepared-computed-arguments` 23/23,
  `issue-7562-prepared-arguments` 54/54 (one classification row now `"indexed"`
  for an evaluated key, intended), `arguments-object` pass; `check:ir-fallbacks` OK.
- Bytes vs origin/main `c091df9b`: `byte-diff-corpus --corpus sample` IDENTICAL
  (2226); `check:prepared-bytes` 804/804 rows identical.
- `arguments-object.ts` 327 lines at first review; split by the release review (below).
- Found, unrelated (fails on main too): `a[i|0]` on a plain array after a loop
  throws PreparedIrProgramInvariantError "i32.trunc_sat_f64_s operand must be f64,
  got externref".

## Follow-up (not this issue)

`arguments` as a value (`Array.prototype.slice.call(arguments)`,
`f.apply(this, arguments)`, `g(arguments)`): 6 test262 ES5 files and common in
libraries. To be filed with its own id when taken.

A nested declaration builds no arguments frame (it is lifted as a closure): the
`nested` term in `argumentsUsePlan`'s post-walk rule exists only to keep each
nested shape's pre-#7717 output, and goes away once a nested declaration builds
a frame. The publish-extras reservation gap for an aborted callee (literal or
computed extras) is fixed here (release review fixes above).

## Acceptance

- Both repro shapes run on the Prepared standalone path; S8.8_A2_T3 compiles and passes.
- New `tests/issue-7717-prepared-computed-arguments.test.ts` per the test list.
- `tests/issue-7562-prepared-arguments.test.ts`, `tests/arguments-object.test.ts`, `check:ir-fallbacks` pass.
- Gates green; ordinary/gc bytes identical; Prepared byte changes only on programs with the new shapes.
