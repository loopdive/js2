---
id: 8381
title: "The linear backend lowers a neutral program: strings on both backends"
status: done
completed: 2026-12-22
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: l
feasibility: hard
reasoning_effort: high
task_type: refactor
area: ir, runtime, backend
language_feature: compiler-internals
goal: ir-full-coverage
parent: 8379
depends_on: [8380]
loc-budget-allow:
  # 2026-12-22: +5 lines, the encoder's arm for `i64.load`, next to its sibling `i64.store`. The file has one arm per
  # opcode; splitting it is not this change.
  - src/emit/binary.ts
  # 2026-12-22: the call of the linear lowering, in the pipeline step where the WasmGC program is finalized.
  - src/compiler.ts
func-budget-allow:
  # 2026-12-22: the same `i64.load` arm.
  - src/emit/binary.ts::encodeInstr
---

# #8381 — The linear backend lowers a neutral program: strings on both backends

Second step of #8379: the first program with objects that runs on both backends from one runtime. A source function that
compares string literals with `===` and reads `.length` compiles for WasmGC and for linear memory.

## Implementation Plan

### Target structure

New directory and boundary layer `src/backend/linear/` (`backend-linear`; it may import `foundation`, `wasm-model` and
`wasm-physical`, so no runtime, IR or WasmGC module), one concern per file:

| File | Concern |
|---|---|
| `quickjs-layout.ts` (in `src/shared/contracts/`) | tags and offsets of quickjs-ng v0.16.1 |
| `declared-types.ts` | what carries a reference (`JSValue` in an i64, or an address in an i32), its tag, the type's number |
| `value-code.ts` | boxing and unboxing of `JSValue` |
| `record-layout.ts` | declared type → layout, loads and stores |
| `type-tests.ts` | type test by tag, or by the type's number in the block header |
| `bump-allocator.ts` | `__alloc`: one pointer that moves up, eight-byte aligned, grows the memory, never frees (ADR-0017) |
| `heap.ts` | construct, fill and copy records and sequences on top of `__alloc` |
| `static-image.ts` | what the globals start with, as data |
| `operand-stack.ts`, `object-lowering.ts`, `function-lowering.ts` | one arm per neutral operation; control flow, variables and calls |
| `module-lowering.ts` | the sealed program → the module that is encoded |

- For linear the ledger (`PhysicalModuleReservations`) keeps neutral bodies and refuses a GC instruction with the name of
  the function that holds it (`src/wasm/physical/neutral-program.ts`).
- The lowering runs where the WasmGC program is finalized, on the sealed module, and leaves a program without records and
  sequences as it is.
- What a type is for (string, rope, character data) is declared by the runtime module that declares the type
  (`stringRecordRoles`), not read off its name.
- The string policy of the linear target allows literals, `===` and `.length`. The gates that ask for `wasmgc:standalone`
  before they admit strings ask one predicate instead (`ownsNativeStrings`).
- `{x: n}`, `[n]` and `"abc".charCodeAt(n)` are refused with the construct's name. (The 48-byte modules that trap come from
  the `test262` entry's `unlowerableBodies: "abort"` policy, which reports each such body; `"refuse"` answers the refusal.)

### Reused and removed

- Reused: the prototype's encoding, layouts, static data and type tests, keyed by declared types.
- Removed: the reader of finished GC modules (`lower-module.ts`) and carrier detection by GC struct name.

### Acceptance

- One test runs the same source on both backends and compares the results.
- WasmGC output stays byte-identical.
- No runtime module exists twice, and no runtime body asks which backend it is for.
- Code quality: the lowering has one arm per neutral operation; no file above 300 lines.

## Result (2026-12-22)

`tests/issue-8381-linear-neutral-program.test.ts` compiles one source for both backends and compares the answers: string
literals, `===`, `!==`, `.length`, string parameters and results, conditions and `switch`. The same file runs
hand-written neutral programs on both: ropes 41 levels deep are flattened and compared, and every object operation answers
and traps alike (null, an index outside, a wrong cast). Linear memory refuses two forms WasmGC accepts: a copy from a
sequence of addresses into one of values, and a branch table that carries a value.

One difference is open: WasmGC takes two declarations of one structure for one type, linear memory does not yet (#8405).

| Program | WasmGC | linear |
|---|---|---|
| `"abcd".length + n` | 160 bytes | 180 bytes |
| `s === "abc"` | 1,038 bytes | 2,491 bytes |

Not yet on linear: `+` on strings, `<`, the string methods, mutable string variables in loops, objects, arrays, closures
and exceptions. Each is refused at compile time.
