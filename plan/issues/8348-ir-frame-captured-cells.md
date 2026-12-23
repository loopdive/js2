---
id: 8348
title: "Prepared IR path: a captured cell across a suspension of the native generator frame"
status: done
completed: 2026-12-22
assignee: ttraenkler/sendev-async-closures
created: 2026-12-21
updated: 2026-12-22
priority: high
horizon: m
feasibility: hard
reasoning_effort: max
task_type: implementation
area: ir
language_feature: generators
goal: ir-full-coverage
sprint: current
related: [8123, 8190, 8038, 7874]
loc-budget-allow:
  - src/ir/from-ast.ts
  # 2026-12-22 (#8348, review): +5 lines in `lowerYield`, which coerced a closure operand to `externref` raw: the
  # frame refusal hid that until a closure could live in a generator body. It now takes the function-value
  # conversion (`functionObjectDynamicValue`).
  - src/ir/builder.ts
  - src/ir/runtime/verify.ts
  - src/ir/core/nodes.ts
  - src/ir/lower-generic.ts
  - src/ir/prepared-program/prepared-component-dependencies.ts
  # 2026-12-21 (#8348): one new IR instruction, `coerce.from_externref`. Its node and doc comment (nodes.ts), its
  # emitter (builder.ts, with the held form `emitRefCellNew`/`emitClosureNew` answer in a generator body), its lowering
  # arm (lower-generic.ts), its verifier rule (verify.ts) and its arm in the exhaustive dependency switch sit beside
  # the arms of its inverse `coerce.to_externref`, which is where an instruction's arms live in these files.
func-budget-allow:
  - src/ir/lower-generic.ts::lowerIrFunctionBody
  - src/ir/lower-generic.ts::emitInstrTree
  # 2026-12-21 (#8348): +8 lines, the lowering arm of `coerce.from_externref` in the instruction switch, beside
  # `coerce.to_externref`. The switch is the function; an arm cannot live elsewhere.
---

# #8348 — a captured cell across a suspension of the native generator frame

## Problem

On the Prepared path a binding that a closure shares is a cell (`refcell.new`, type `boxed`), made where the binding
is (#7354 L0c). A generator's native frame holds plain scalars only (`isNativeFrameValue`,
`program/prepared-async-frame-layout.ts`), so a generator body cannot hold a cell:

- A generator that reads or writes a local or a parameter of its enclosing function refuses at its lowering with
  `a generator's frame cannot hold its captured cell "n"` (`async/generator-closures.ts`). The closure becomes the
  run-time abort, so the program compiles and then traps at the call.
- A local of the generator body that an inner closure captures refuses with `its frame cannot hold value N of type
  boxed` once the cell is read after a suspension (#8190 keeps the cell with its closure only inside one state).

Probes on main `f7a235c5be` (2026-12-21, `.tmp/probe.mts`, standalone Prepared script, each compiles and then traps
with `unreachable`; node prints `5,6`):

| Program | Abort body |
| --- | --- |
| `function outer(n) { return function* () { yield n; yield n + 1; }; }` | captured cell "n" (a parameter, never written) |
| `function outer() { var n = 5; return function* () { yield n; yield n + 1; }; }` | captured cell "n" (never written) |
| `… var g = function* () { yield n; n = n + 1; yield n; };` | captured cell "n" (written inside) |
| `var g = function* () { var n = 1; var f = function () { return n; }; yield f(); n = 2; yield f(); };` | value 3 of type boxed |

Async functions inherit the limit through #8333's coroutine (measured on its head `f242327be1`: an async function
that reads an outer local traps). It weighs more there: test262's async helpers are closures over locals.

Not this mechanism: a closure that captures a per-iteration `let` of a `for` head refuses for **every** function on
main, also a plain one (`closure inside … captures non-local binding "i": a slot or nested function has no capture
field`). The front end makes no cell per iteration yet. That stays a refusal at the lowering and is listed under
"Remaining".

## Implementation Plan

### Representation

A cell or a closure in a suspending body is **held by the frame as its `externref` view**, and every reader derives
the typed reference from that view again.

- `externref` is a frame scalar already, so the frame layout, the frame engine and the backend do not change. A
  WasmGC struct reference converted with `extern.convert_any` and back is the same reference, so the cell's identity
  and its sharing between the enclosing function, sibling closures and generator instances are kept.
- The view is `coerce.to_externref` with the flag `frameView`. The flag says the result is no value of the language:
  the dynamic-value legalization admits it without a carrier kind, while an unflagged coercion of a typed closure
  keeps its refusal (`coerce.to_externref of … closure`). The producer must never run a view twice, since the
  `refcell.new` fused into it would allocate a second cell; `rematerializes` on main (#8318) already repeats only
  a conversion rooted in a constant, so that needs no change here.
- The way back is one new IR instruction, `coerce.from_externref`: its `resultType` names the reference type, the
  lowering is `any.convert_extern` and the emitter's existing downcast (`emitFromExternref`). It is pure.
- The producer **rematerializes** it (`async-linear-prepare.ts`, the rule string constants have: `inlined`): the
  typed reference is no plan value; each helper that reads it runs the cast in its own prefix and takes the
  `externref` view as its parameter. The view is an ordinary plan value and is spilled like any other.

Why a new instruction and not an existing one. The IR had no typed way from `externref` back to a reference:

| Existing instruction | Why it cannot carry this |
| --- | --- |
| `coerce.to_externref` | one direction only; its result is `externref` or a `callable` pack |
| `unbox` | reads the payload of a tagged dynamic value (`JsTag`); a cell or closure struct is no tagged value, and its result is a scalar or a string, not a reference type |
| `refcell.get` / `closure.cap` | read through a typed reference, which is what is missing |
| `call` of a runtime helper | a helper per reference type, an allocation site and an effect the producer could not rematerialize |

Why one mechanism covers the cases:

| Case | How it reaches the mechanism |
| --- | --- |
| a read-only capture | on this lane it is a cell too; the entry passes the view |
| a capture written inside or outside | the same cell object on both sides |
| a captured parameter | the entry's cell of the parameter |
| two instances of one generator | both receive the view of the same cell |
| a cell of the body's own (`var n` captured by an inner closure) | `refcell.new` in a generator body yields the held form at once |
| a closure of the body's own, called across yields | `closure.new` in a generator body yields the held form at once |
| a nested closure | its `closure.new` runs in a helper whose prefix derives the typed cell |
| a capture in `try`/`finally` around a `yield` | the view is live in the handler states as any spill |
| a per-iteration `let` | not covered: no cell exists per iteration for any function yet (see Refusals) |

### Target structure

| Module | Change |
| --- | --- |
| `src/ir/core/nodes.ts`, `src/ir/lower-generic.ts`, the verifier and the analyses with an exhaustive switch | `coerce.from_externref` beside `coerce.to_externref`, each arm next to its sibling's; `frameView` on `coerce.to_externref`. |
| `src/ir/builder.ts` | `emitCoerceToExternref(value, true)` (the view) and `emitFrameHeld` (the reference derived from it). `emitRefCellNew` and `emitClosureNew` answer the held form in a generator body (`funcKind`): the two places such a reference is made. |
| `src/ir/async/async-linear-prepare.ts` | `coerce.from_externref` joins the rematerialized values of `helperEmitter.instruction` and the deferrable instructions of `fuseInstructions`. No new walk. |
| `src/ir/program/dynamic-value-legalization.ts` | the `coerce.to_externref` arm admits a frame view. |
| `src/ir/async/generator-closures.ts` | An entry binding that is a cell passes its view; the body unit binds the cell derived from its parameter. The refusal `a generator's frame cannot hold its captured cell` goes. (+14/-4; Session C and #8383 work in this file.) |

Reuse: the producer's rematerialization (`inlined`, `inlinedPrefix`) and its fusing of a non-frame value into its one
reader (`fuseInstructions`: `refcell.new` and `closure.new` into their view); the emitter's downcast.

Removed: the captured-cell refusal of `generator-closures.ts`, and the frame refusals `its frame cannot hold value N
of type boxed` / `of type closure` for these shapes. Session B's open PR #8387 (#8318) teaches `closureRegions` to
keep a body cell with its closure inside one state and still refuses a cell across a suspension. With this mechanism
a body's `closure.new` has one reader (its view), so `closureRegions` (which starts at a closure read twice) no
longer finds these regions. Once both are on main, the PR that lands second measures whether the region code still
has a user and removes what has none.

### Refusals

A shape that does not work refuses at the lowering by name, as today, never by a wrong answer or a trap of its own:

- A closure that captures a per-iteration `let` of a `for` head: `closure inside … captures non-local binding "i": a
  slot or nested function has no capture field` (`functions/closure-captures.ts`). It refuses for every function on
  main, also a plain one. No open issue owns it on the Prepared path (#1453 fixed the legacy compiler).
- A frame value of another reference type (`its frame cannot hold value N of type string`, …) stays the existing
  refusal: this issue adds cells and closures, not a general erasure.

### Acceptance

- Correctness, `tests/issue-8348-ir-frame-captured-cells.test.ts`, each against node: a read-only capture; a write
  inside seen outside and the reverse; two instances of one generator sharing the cell; captured parameters; a body
  local captured by an inner closure and written across yields; a capture in `try`/`finally` around a `yield`; the
  per-iteration `let` still refuses by name.
- Yield from a run on the generator files under `test/language`, before and after, same base, no pass lost; every
  program without a generator compiles to the same bytes (`scripts/prepared-byte-identity.mts`).
- Code quality: no second frame representation, no change to the frame layout or the backend frame engine, the new
  instruction's arms beside its inverse's, the producer change inside the existing rematerialization rule.

## Result

Measured 2026-12-21 on base `def3469abf` (main) against the branch, both built from the same checkout by file copy,
CI settings (`TEST262_COMPILER_PATH=ir`, standalone, honest oracle), pool 2.

- **Candidate list.** 389 files under `test/language` in which a sync generator sits inside a function or holds a
  function or class in its body (AST scan of the 5,872 files that mention a generator). Runs `genbase2` and
  `genafter`: **208 → 216 pass, none lost**. The 8 gained all stopped at `its frame cannot hold value N of type
  boxed`: `scope-paramsbody-var-open/close.js` and `yield-as-identifier-in-nested-function.js` under
  `expressions/generators` and `statements/generators`, `expressions/object/method-definition/yield-as-identifier-in-nested-function.js`
  and `statements/function/param-dflt-yield-non-strict.js`. One file moved from a compile timeout to a refusal by
  name (object rest in a pattern; load, not this change).
- After merging main `adcc447cba` (run `genafter2`, same list): **219 pass**, none lost against either earlier
  run; the 3 more are main's own (#8268, computed generator method names). That merge showed one interaction: a
  name string between a closure and its reader no longer fused, because the derived closure reference stood
  between them. `fuseInstructions` now counts `coerce.from_externref` as deferrable (it runs in the reader's helper
  too); `tests/generator-method-names.test.ts` passes.
- The refusal `a generator's frame cannot hold its captured cell` does not occur in test262's generator files: its
  tests define generators at the top level, where a captured name is a global. The mechanism's larger use is the
  async function on the same frame (#8333), whose test helpers are closures over locals: with this branch applied
  on #8333's head `4a9bd02fcd` in a scratch copy, an async function expression that reads and writes an outer
  local and calls an inner arrow across two awaits prints what node prints.
- **Byte identity.** `scripts/prepared-byte-identity.mts`, all 805 proving programs, base against branch: no
  difference (748 compile to bytes, 57 refuse the same way).
- **Tests.** `tests/issue-8348-ir-frame-captured-cells.test.ts` (4, against node). The refusals this removes are
  taken out of `tests/issue-8123-ir-dstr-generators.test.ts` and `tests/issue-8124-ir-generator-methods.test.ts`.
  `tests/issue-8130-ir-generator-function-prototype.test.ts` has one row that fails on the base too (a `for-in` over
  a generator function no longer aborts and answers what node answers); not touched here.

### Review of PR 8418 (lane-classes, 2026-12-22)

- `yield f` of a closure over a captured cell was a whole-program compile error (`coerce.to_externref of a value of
  type closure`): `lowerYield` coerced the operand raw, and on main the frame refusal stopped the body before the
  legalization saw it. `lowerYield` now yields a closure as its function value (`functionObjectDynamicValue`); the program is in the
  test file, with the yielded function's identity.
- The class generator method row this PR had removed from `tests/issue-8124-ir-generator-methods.test.ts` is back
  as a positive row here (an instance and a static method with an inner closure).
- F2 (a verifier rule that a flagged view is read only by `coerce.from_externref` or passed to the body unit) is not
  taken: the view crosses a function boundary as a call argument and a parameter, so the rule is a use walk over
  two functions, not a few lines.
- The same class remains for one shape, and is not fixed here: `throw f` of a closure-typed local. In a generator
  whose body this change now admits it is a refusal of the program by name at compile time, where main had the
  generator's abort body; a plain function with `throw f` does not compile on main either. PR 8412 (#8344, the ES5
  lane) closes it for every function: its `lowerThrowStatement` throws a closure as its function value, by the
  value's type, so the generator shape is covered. Both sites end in the same rule, `functionObjectDynamicValue`
  (`functions/function-object-lowering.ts`): `lowerYield` calls it directly, as #8344's throw does. Once both are on
  main, `lowerYield`'s test `type.kind === "closure"` should become #8344's predicate `isFunctionObjectValue`.

### Remaining

- A per-iteration `let` captured by a closure: refuses by name for every function; 0 files in the four runs of this
  issue stop there (`genbase2`, `genafter`, and the ES2017 runs `basefam`, `baserest`). No issue owns it.
- `closure mutable capture "…" has no cell in scope` (4 files of the list: a generator expression's own name or a
  `var` of the same name written inside): the binding has no cell at all, which is a front-end gap, not the frame.
- `its frame cannot hold value N of type string` (3 files): a computed string across a yield.
