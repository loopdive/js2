# One compiler, two backends

> Read this before touching anything under `src/ir/` or `src/backend/`.

js2 has one compiler. A program goes through the front end (`src/frontend/`, `src/checker/`), becomes typed IR
(`src/ir/`), is optimized there as a whole, and is written by one of two backends:

| Part | Role |
| --- | --- |
| `src/ir/from-ast.ts`, `src/ir/program/` | Makes the IR of every function, class and module from the syntax tree. |
| `src/ir/nodes.ts`, `src/ir/dialect/js.ts` | The instructions: neutral ones, and those whose meaning comes from JavaScript. |
| `src/ir/analysis/`, `src/ir/passes/` | Types, effects, escapes; the optimizer. |
| `src/ir/runtime/` | JavaScript's operations and built-ins, written once for both backends. |
| `src/ir/backend/`, `src/ir/lower.ts` | The contract a backend fulfils, and the lowering to it. |
| `src/backend/wasmgc/` | Objects as WasmGC structs and arrays (`standalone`, `wasi`). |
| `src/backend/linear/` | Objects as addresses in linear memory, with an allocator and collector of its own (`linear`, native programs). |
| `src/emit/` | The binary and the text form. |

Both backends stay: they are alternatives, and the target decides.

Until December 2026 there was a second compiler that wrote Wasm straight from the syntax tree (`src/codegen/`,
`src/codegen-linear/`), and functions the IR did not support fell back to it. It is gone (#8896); branch `direct-codegen`
keeps its last version, and older issues and documents speak of it. What the compiler lacks is an error that names the
construct and its place, never another path.

## Where does my change go?

- **How a construct of JavaScript behaves**: the IR. Look for an operation that says it already; extend `from-ast.ts` and
  `nodes.ts`, or the runtime in `src/ir/runtime/`.
- **How an operation looks in Wasm**: where both backends do the same, `src/ir/lower.ts`; where they differ, an intent of
  the emitter contract with one implementation in each backend. The IR says "compare object identity" and never `ref.eq`.
- **Layout, allocation, encoding**: that backend alone. Don't add a knob to the IR for it.

An example: `Array.prototype.includes` walks an array and answers a boolean on both backends. It is one operation in the
IR. Only loading an element differs, `array.get` or `i32.load`, and each backend already has that.

`src/ir/types.ts` is shared on purpose: it lists Wasm's own instructions, and both backends write Wasm.

## The producer axis

The backend axis is about **lowering**: which Wasm shape. The producer axis is a different question:

> **Does this instruction's meaning come from a language specification, or from
> compilation in general?**

`dyn.truthy` is ECMA-262 §7.1.2. `iter.next` is the JS iterator protocol.
`await` is JS async semantics. None of them means anything to a source language
that is not JavaScript. Those live in **`src/ir/dialect/js.ts`**. The neutral
core — control flow, calls, closures, refcells, slots, arithmetic, try/throw —
stays in `src/ir/nodes.ts`.

The boundary is enforced, not conventional (`scripts/check-ir-dialect.mjs`, in
`quality`): only `nodes.ts` may import a dialect (it assembles the `IrInstr`
union and re-exports the names), and it must re-export every name a dialect
declares. The split is a declaration move — all 54 importers of `nodes.js` are
unaffected.

**Unsettled kinds stay in core.** `vec.*`, `class.*`, `object.*`, `string.*`,
`box`/`unbox`/`tag.test`, `forof.vec`/`forof.string` and `coerce.to_externref`
are *not* in the dialect, because whether they are neutral is genuinely open —
`string.*` is already parameterized by `IrStringEncoding` rather than
hardcoding UTF-16. #4551 owns the per-kind verdict. Placing a kind on a hunch
gives a guess the authority of a lint rule.

### The tag-domain seam (#3954 phase 1)

The dialect split answers "which instruction kinds are JavaScript's?". The
**tag-domain seam** answers the other half: "what does a *dynamic value* mean?".

`IrType`'s dynamic leaf no longer names ECMAScript. It carries an opaque
`TagId` resolved against a **`TagDomain`** (`src/ir/tag-domain.ts`, a
zero-import leaf) that states four things about a source language's dynamic
values: the partition set, each partition's Wasm-carrier kind, the refinement
lattice, and the truthiness / numeric-coercion predicates.

- **`src/ir/js-tag-domain.ts`** is the sole implementation — ECMAScript. Every
  predicate arm there **cites its spec clause** (ToBoolean §7.1.2, ToNumber
  §7.1.4, …), so a reader can tell a conformance decision from a lowering
  convenience without already knowing which it is. That legibility is the
  deliverable; a second front-end is a side effect.
- **`src/ir/producer.ts`** is the single wiring point — a pure lookup from
  producer id to domain, deliberately not a mutable global (a domain left set
  by a previous compilation would silently reinterpret the next one's tags, and
  this process runs many compilations).
- **`scripts/check-jstag-seam.mjs`** (in `quality`) ratchets it: a committed
  per-file baseline of direct `JsTag` value usage under `src/`, growth fails,
  `--update-on-decrease` banks improvements. The JavaScript producer (`from-ast.ts`) may name JavaScript partitions.

**C++ is an explicit non-goal on this axis, now and later.** It needs value
semantics, copy/move/destructors, RAII scope-exit lifetimes, pointer
arithmetic, precise struct layout/ABI and template monomorphization;
`IrType`'s `object`/`class`/`boxed` kinds all assume GC-managed reference
identity and cannot express "destroyed at scope end". A C++ front-end should
target LLVM. Do not design for it.

Full design: #3954 (four phases — this tag-domain seam, the dialect split,
synthetic-tag-domain falsification, out-of-tree producer).

## How to verify the layering

- `check:ir-layering`: `src/ir/` imports no backend.
- `check:import-cycles`: the largest import cycle does not grow (`-- --verbose` lists it).
- `check:flat-dir-budget`: the number of files directly in a directory does not grow.
- `check:ir-dialect` and `check:jstag-seam`: the producer axis above.

Deliberate growth is granted in the frontmatter of the pull request's own issue file (`import-cycles-allow:`,
`flat-dir-budget-allow:`) with a dated reason; the baseline files are never edited in a pull request.

## See also

- [`target-architecture.md`](target-architecture.md): the contract of a backend and the module layers.
