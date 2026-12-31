# One compiler, two backends

Start with the [compiler tour](../compiler.md) to follow a working example.
Three questions determine where a change belongs.

| Question | Current implementation |
| --- | --- |
| What does this source construct mean? | The frontend and [IR instructions](../../src/ir/core/nodes.ts) express the operation and its effects. JavaScript-specific operations live in the [JS dialect](../../src/ir/core/dialect/js.ts). |
| What can we prove about this program? | [Whole-program preparation](../../src/ir/prepared-program/program-preparation.ts) and [optimization](../../src/ir/prepared-program/program-middleend-ir.ts) track types, calls, ranges and allocations. |
| How do we store and access values? | [Backend lowering](../../src/compiler/prepared-lowering.ts) turns [neutral operations](neutral-object-operations.md) into WasmGC or linear-memory instructions. |

## Which axis is my change on?

- **Language.** Language features and semantic fixes belong in IR or the
  shared runtime. Until December 2026 a second compiler wrote Wasm straight
  from the syntax tree (`src/codegen/`, `src/codegen-linear/`). It is gone
  (#8896); branch `direct-codegen` keeps its last version, and older issues
  and documents speak of it.
- **Storage backend.** Both backends implement the same semantic operations.
  WasmGC uses structs and arrays. Linear memory uses addresses and explicit
  layouts. Their implementations meet at [neutral object operations](neutral-object-operations.md).
- **Execution environment.** WASI supplies system calls. The CLI's
  `--target wasi` selects WasmGC. The API can also ask for a linear-memory
  command with `target: "linear", environment: "wasi"`. The [target profile](../../src/target-profile.ts)
  records these choices separately.

## Concrete example: a new array method

Start with observable behaviour such as callback order, holes, mutation and
exceptions. Find a related [array operation](../../src/ir/program/dynamic-array-callback.ts)
and the existing runtime helpers. Keep those rules shared. If an operation
needs a different physical representation, change the relevant backend and
compare the two outputs with the [parity checks](neutral-object-operations.md#checking-a-change-on-both-backends).
For a fast path also test the case where its assumptions fail.

## The producer axis

An operation like `dyn.truthy` expresses ECMAScript's conversion to a boolean.
The [dialect module](../../src/ir/core/dialect/js.ts) declares its meaning.
The [core instruction union](../../src/ir/core/nodes.ts) re-exports these types
so consumers can operate on one instruction set. Use the
[dialect check](../../scripts/lib/check-canonical-ir-dialect.mjs) and
[kind neutrality check](../../scripts/check-ir-kind-neutrality.mjs) when
adding a kind.

### Dynamic values

A [tag domain](../../src/ir/core/tag-domain.ts) describes the possible
partitions of a dynamic value and the facts that a type check establishes.
Read the [JavaScript domain](../../src/ir/runtime/js-tag-domain.ts) alongside the
dialect. A tag can select an operation without fixing a physical layout.

## Historical direct path

What the compiler lacks is an error that names the construct and its place,
never another path. Decline unsupported input before acceptance and keep failures after acceptance
visible. See [acceptance and emission](../../src/compiler/prepared-emission.ts).

## How to verify the layering

- `pnpm run check:ir-dialect` checks the single point where IR incorporates
  the JavaScript dialect.
- `pnpm run check:ir-layering` rejects imports from IR into the compiler
  drivers, CLI and other higher layers. It also compares direct dependencies
  on `src/backend/` with the change base. Each new pair of source and target
  files fails, even when another pair disappears. A type-only dependency may
  replace a runtime import. Introducing a runtime import where only types
  were used fails. The check scans TypeScript files and rejects computed
  imports whose destination it cannot establish. The IR's own
  `src/ir/backend/` contracts stay internal.
- `pnpm run check:compiler-boundaries:inventory` lists the current dependencies
  and separates enforced rules from the remaining architecture work. At
  `ea111ca3a8317f`, IR still directly depended on WasmGC through 27 runtime
  and 10 type-only file pairs. The goal is to remove these dependencies.
- `pnpm run check:prepared-closure` checks the modules reachable from the Prepared path.
- `pnpm run check:import-cycles` checks for new or growing import cycles.

## Host accelerators

The former `--host-accelerator` option and JavaScript-host targets are rejected
on this branch. See [the target definitions](../../src/target-profile.ts).
The platform can still provide requested services such as clocks and timers.

## See also

- [Target architecture](target-architecture.md) records the intended layering.
- [IR interchange contract](../ir/ir-contract.md) specifies the serialized format.
- [Original IR decision](../adr/0012-intermediate-representation.md) explains the design.
- [Historical adoption report](../../plan/log/ir-adoption.md) tracks the selection of the older compiler.
