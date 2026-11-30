---
id: 7666
title: "Prepared IR path: pure f64 leaf callables; admit the Math library (exp, log, pow, round, sign)"
status: done
completed: 2026-11-28
assignee: ttraenkler/math-prepared
created: 2026-11-28
updated: 2026-11-29
priority: high
feasibility: hard
reasoning_effort: high
task_type: implementation
area: stdlib, ir, compiler
goal: ir-full-coverage
sprint: current
horizon: m
es_edition: ES5
related: [7566, 7665, 7354]
import-cycles-allow:
  - ir->stdlib: 1 # 2026-11-28 (#7666): src/ir/f64-leaf-callables.ts reads the Math library registry (src/stdlib/math/index.ts), which imports nothing from src/ir; no file cycle and no SCC growth. The directory pair counts as two-way only because three other stdlib files import IR types.
  - stdlib->ir: 3 # 2026-11-28 (#7666): the three existing edges (number-format.ts, object-runtime.ts, strings.ts), counted for the first time because the pair above became two-way; none is new.
---

# #7666 — the Math library on the Prepared whole-program IR path

Slice 8 of [#7566](7566-correct-math-library.md).

## Problem

On the Prepared path (`wholeProgram: prepared-program-required`, wasmgc standalone) a `Math` member whose body is a
library function is refused: `intrinsic math.exp needs callable provider materialization`. The physical plan knows
one kind of support function without a carrier, the remainder helper `__fmod` behind `%`, and it is wired for that
helper alone (`planNumberRemainders`, `reserveNumberRemainders`, `buildNumberRemainderBody`, `remainderRows`).
`Math.pow(2, 32) - 1` in `test262/harness/propertyHelper.js` is the next stop of about 900 ES5 tests; `pow` itself is
#7665.

## Implementation Plan

Target structure — one resource, "pure f64 leaf callable": a function of f64 parameters and one f64 result that needs
no carrier and calls only other leaves.

| Step | Module | What |
| --- | --- | --- |
| list | `src/ir/f64-leaf-callables.ts` (new) | the two remainder recipes and the library registry's exact functions, one shape: the binding a body calls it by, and a library-function descriptor (`name`, `arity`, `callees`, `source` or `build`) |
| planner | `src/ir/program-physical-plan.ts` `planF64Leaves` (was `planNumberRemainders`) | the leaves the projection's providers select by symbol, with their callees; each with its ABI entry |
| reserve, bind, fill | `src/ir/program-consumer.ts` `reserveF64Leaves`, `bindPhysicalAbi`, `fillPhysicalScalarResources` | one loop each; the body comes from the descriptor |
| body | `src/ir/math-runtime-providers.ts` `f64LeafBody` → `src/codegen/math-helpers.ts` `buildMathLibraryBody` | `build()` for a physical leaf, the lowered library IR for a source leaf |
| census | `src/compiler/prepared-provider-census.ts` `f64LeafRows` (was `remainderRows`) | one join of the leaf providers to the completed leaves |

- **Reused**: the registry (`MATH_LIBRARY`, its `callees`), the self-host IR builder and its process cache
  (`buildSelfHostedIr`), the IR lowering, the provider catalogue (`RUNTIME_PROVIDERS`), the supplemental-ABI
  mechanism the native setups use, and #7564's call arm (argument conversion, pristine-`Math` rule).
- **Removed**: the remainder-only planner, reserve, fill and census join, and the plan's `earlyMagnitude` field (the
  recipe is the leaf's own `build`).
- **Admission is structural**: a registry function is a leaf when neither it nor anything it calls is in the legacy
  lists of `src/stdlib/math.ts` (`EXACT_MATH_LIBRARY`). A function ported later, `pow` included, becomes a leaf by
  joining the registry. A legacy member has no leaf, so its intrinsic stays without a reserved callable and the
  program is refused with the member's name.
- **Why the list is not in `src/ir/runtime/number-remainder-callables.ts`** (the parent plan's suggestion): that
  module is a `clean` `ir-runtime` module, which may not import `src/stdlib` or `src/wasm/physical`
  (`scripts/compiler-boundaries.json`). It keeps the remainder's declaration and providers; the list sits beside the
  planner.
- **Demand**: a remainder is called by the program's IR and already has a program ABI entry; a Math member is reached
  through its intrinsic's provider, and a helper only by another leaf, so those two get a supplemental entry, planned
  like the native setups' entries.

Code-quality criterion: no function, type or loop exists once for the remainder and once for Math; the planner, the
reserve, the fill and the census each have one arm that does not ask which kind of leaf it holds;
`src/ir/from-ast.ts` does not grow; no new file under `src/ir/` acquires a `src/codegen/` import.

Acceptance:

- Every admitted member agrees with node on at least 14 inputs through the Prepared path, each agreement with a wrong
  twin that fails. Argument rules (missing, extra, non-number, unused result) and a program-replaced member agree with
  node or refuse.
- Unported members are refused by name: never a wrong value, a trap, an invalid module or a compile throw.
- A Prepared program without Math, and one using only `%`, compile byte-identical; the ordinary pipeline is
  untouched.
- `test262/test/built-ins/Math/{exp,log,round}` on the Prepared path: no pass lost.

## Result (2026-11-28)

The one resource, as built:

| Step | Where |
| --- | --- |
| list | `src/ir/f64-leaf-callables.ts`: `F64_LEAF_CALLABLES` (two remainder recipes, then `EXACT_MATH_LIBRARY`), `f64LeafSymbol`, `f64LeafClosure` |
| planner | `src/ir/program-f64-leaves.ts` `planF64Leaves` |
| reserve, bind | `src/ir/program-consumer.ts` `reserveF64Leaves`, `bindPhysicalAbi` |
| fill | `src/ir/program-f64-leaves.ts` `fillF64Leaves` → `src/ir/math-runtime-providers.ts` `f64LeafBody` (the dispatch: a physical builder, a registry `build`, or a source body) → for a source body only, `src/codegen/stdlib-selfhost.ts` `lowerMathLibraryFunction` |
| census | `src/compiler/prepared-provider-census.ts` `f64LeafRows` |

Gone: `planNumberRemainders`, `PhysicalNumberRemainder` (with `earlyMagnitude`), `reserveNumberRemainders`, the
remainder fill loop and `remainderRows`. The plan field is `f64Leaves`.

Deviations from the plan above, and why:

- The planner and the fill sit in their own module, `src/ir/program-f64-leaves.ts`: `program-physical-plan.ts` and
  `program-consumer.ts` are at their LOC ceiling and `planPhysicalSetup` at its function ceiling. Neither grew
  (1,511 → 1,462 and 1,504 → 1,504 lines).
- Demand is read from the projection's providers (a provider selects a leaf by symbol), not from the program ABI
  entries: a Math member has no program entry. A leaf the program's IR calls must still have its program entry, and
  a program entry naming a leaf no provider selects is an invariant failure, as before.
- `src/ir/f64-leaf-callables.ts → src/stdlib/math/index.ts` is the first value import from `src/ir` into
  `src/stdlib`, so the import-cycle gate reports the directory pair as two-way (three other stdlib files import IR
  types). Granted in the frontmatter; there is no file cycle and the largest SCC is unchanged (708 files). The
  alternative without a grant was to pass the registry through `src/codegen/math-helpers.ts`, which hides the edge.
- The manifest's hand-kept `dependencies` lists (`src/ir/runtime/manifest.ts`) are **not** derived from the registry
  here: #7665 edits the same provider rows, and the Prepared path does not need the derivation (a leaf provider has
  no provider dependencies: what its body calls is the registry's `callees`). Still open.

Admitted (wasmgc standalone): `Math.exp`, `Math.log`, `Math.round`, `Math.sign`. Refused by name
(`intrinsic math.<m> needs callable provider materialization`): `sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2`,
`pow`, `**`, `cbrt`, `log2`, `log10`, `log1p`, `expm1` and the hyperbolic members. Also refused, as on main: another
arity (`Math.exp()`, `Math.exp(1, 2)`), and any program that writes a `Math` member (direct, through an alias, under
a computed key, with `Object.defineProperty`, or after the first call).

`pow`, shown on a throwaway local merge of `origin/claude/7665-math-pow` (53b4091d01) into this branch (merged
without conflict, never pushed, no further change): `Math.pow(2, 32) - 1` compiles and answers 4294967295; 18 further
`pow`/`**` results (special values, `pow(2, -1074)`, `pow(5, -5)`, `pow(2, 1/3)`, string arguments) agree with node
22, each with a wrong twin that throws; `Math.sin` stays refused there.

Measurements (node v22, this machine):

- Probes against node in a fresh realm, each agreement with a wrong twin (`.tmp/probe.mts`, not committed): 8
  programs right (the four members on 26 inputs each; non-number arguments; evaluation then conversion, once; unused
  results; a throwing `valueOf`; untyped parameters; beside `%`), 18 refused, 0 aborted, 0 wrong, 0 invalid, 0
  exceptions.
- test262 on the Prepared path, `built-ins/Math/{exp,log,round}` (29 files; 17 carry an `es5id`, the 16 passing ones among them): 0 pass / 29
  compile errors on main → 16 pass / 13 compile errors. No pass lost. The 13: `Object` not in scope (9), `Math` as a
  value (3), `Number.EPSILON` (1). Three passing files (`exp/S15.8.2.8_A5`, `log/S15.8.2.10_A3`,
  `round/S15.8.2.15_A6`) fail when their last assertion is flipped; they end at the run-time abort rather than at a
  thrown `Test262Error`.
- Byte identity, Prepared path, main vs head: 8 programs compile to the same sha256 (4 using `%`, 2 without Math or
  `%`, and the `assert.js` + `sta.js` prelude with and without `%`); 2 more are refused identically.
- Byte identity, ordinary pipeline: 6 programs × `gc` and `standalone` (library members, legacy members, `%`, none),
  12 of 12 identical.
- Cost: `var out = "" + Math.exp(1)` is 23,752 bytes against 23,322 for the `%`-only program; the 44-call program is
  27,319 bytes. A leaf is one reserved function per binding, so a second call site adds a call.
- `src/ir/from-ast.ts`: 17,064 lines before and after.

Tests: `tests/issue-7666-math-prepared.test.ts` (8 agreements with wrong twins, 13 refusals).
`tests/issue-7564-prepared-math.test.ts`: the two refusal rows for `exp` and `round` now name legacy members.
`tests/issue-3525-prepared-number-remainder.test.ts`: the plan field and the invariant's text follow the rename.

For whoever lands second of #7665 and this: the `Math.pow` and `**` refusal rows of
`tests/issue-7564-prepared-math.test.ts` go stale once both are on main.

## After #7665 landed (2026-11-29)

`origin/main` with #7665 (4c0ccf0d72) is merged in, without conflict and with no further Prepared change: `pow` is a
leaf because it joined the registry.

- Admitted now: `Math.exp`, `Math.log`, `Math.pow`, `Math.round`, `Math.sign`, and `**` / `**=` on number operands.
  `**` on an operand that is not known to be a number (`var a, b; a ** b`) is refused by name; `Math.pow(a, b)` on
  the same operands converts and agrees.
- `tests/issue-7564-prepared-math.test.ts`: the two `pow` / `**` refusal rows are one agreement row
  (`Math.pow(2, 32) - 1`, `x ** 0.5`, `x **= 2`, seven ES5 15.8.2.13 special-value pairs).
  `tests/issue-7666-math-prepared.test.ts`: `pow` on 18 pairs and two converting calls. Each with a wrong twin.
- Line 35 of `test262/harness/propertyHelper.js` (`var nonIndexNumericPropertyName = Math.pow(2, 32) - 1;`) after the
  `assert.js` + `sta.js` prelude compiles, validates and runs: asserting 4294967295 returns, asserting 4294967296
  throws.

## Review (2026-11-29)

The adversarial review of e7891528bf found no wrong value, refusal, or byte difference. Its notes, each closed:

| Note | Outcome |
| --- | --- |
| `%` reached `codegen/math-helpers.ts::buildMathLibraryBody` for a one-line dispatch | Fixed: `f64LeafBody` dispatches; `buildMathLibraryBody` is gone. Codegen is entered only for a source body (`lowerMathLibraryFunction`). `math-helpers.ts` re-exports that one function because the IR layering gate counts codegen modules per IR file, and `math-runtime-providers.ts` already imports this one. |
| The remainder symbols and arity were a second hand list, typed as `MathLibraryFunction`; the member binding relied on `math.undefined` not being an intrinsic | Fixed: `F64LeafCallable` is `{ ref, arity, body }` with `body` a library function or a physical builder; the remainder leaves are mapped from `NUMBER_REMAINDER_DECLARATIONS` (`src/ir/runtime/number-remainder-callables.ts`); a helper is told from a member by `mathLibraryMember`. |
| The planner and the census each re-inlined the canonical-provider check | Fixed: `canonicalProvider` moved to `src/ir/program/data.ts` (beside `preparedIrDataMismatch`, importable by both) and is the one check in `planF64Leaves`, `f64LeafRows` and the census's two older callers. The census's "dependencies are selected leaf providers" clause went with it: no leaf provider has dependencies. |
| `PhysicalF64Leaf.referenceKey` duplicated `entry.structuralReferenceKey` | Fixed: the field is gone; the entry's key is typed as present. |
| The forged-plan test's invariant text was renamed rather than removed (#7380) | Fixed for that pin: the four forgeries must throw a `PreparedIrProgramInvariantError`, whatever its text. The stage-2 texts in the same table predate this slice and are left to #7380. |
| The `ir` ↔ `stdlib` directory grant | Accepted by the review. Follow-up, not this PR: move the registry out of the directory whose other files import IR. |

Not fixed here, recorded: on main, and on this branch alike, a program that redeclares `Math`
(`var Math; var g = function () { return 1; }; … Math.exp(1)`) throws where node answers; the same holds for
`Math.abs`, which this slice does not touch.

Behaviour after the review commits, main (4c0ccf0d72) vs head: 4 Prepared programs without Math (2 using `%`) and 4
ordinary programs × `gc` / `standalone` compile to the same sha256; `%` on 22 pairs (±0, NaN, ±Infinity, huge, tiny,
negative operands) and `exp` / `log` / `round` / `sign` on 10 inputs each agree with node, −0 told from 0, each with
a wrong twin that throws.

## Implementation plan for Math.pow through a realm value

When the shared member-fold proof cannot prove the original `Math.pow`, use
ordinary property lookup on the realm's Math object. The existing builtin
identity dispatcher supplies ToNumber and calls the same exponentiation provider
as the direct call. Keep unmodelled members behind the realm's missing-property
guard and retain the existing direct plans. Acceptance covers a property replaced
by argument evaluation, detached calls, omitted arguments, and the unchanged
Math refusal cases.

The Math, Prepared numeric and realm catalog suites pass all 62 tests. In the
unchanged Date.UTC length original, a serial run of the calendar integration
advances from a compile error at Math to an abort in verifyProperty's saved
getOwnPropertyDescriptor call. This is a later failure, not a passing Test262 row.
