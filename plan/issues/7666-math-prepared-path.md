---
id: 7666
title: "Prepared IR path: pure f64 leaf callables; admit the Math library (exp, log, round, sign)"
status: in-progress
assignee: ttraenkler/math-prepared
created: 2026-11-28
updated: 2026-11-28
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
