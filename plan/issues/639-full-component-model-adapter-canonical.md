---
id: 639
title: "Full Component Model adapter (canonical ABI)"
status: in-review
created: 2026-03-19
updated: 2026-12-28
priority: critical
feasibility: hard
reasoning_effort: max
goal: platform
sprint: Backlog
depends_on: [600]
files:
  src/compiler/component/wrap.ts:
    new:
      - "Link the final core binary and checked world with jco"
  src/compiler/component/:
    new:
      - "TypeScript boundary, memory32 layout, and canonical ABI adapters"
  src/ir-option/compile.ts:
    modified:
      - "Plan the interface before erasure and package the optimized core"
  src/cli.ts:
    modified:
      - "Add --component and support standalone --wit on the IR path"
---
# #639 — Full Component Model adapter (canonical ABI)

## Timers and JavaScript integration

The existing realm timers and resume entry use WASI clocks and poll.
The adapter starts the core once its imports are connected. Linked providers
share the clock and poll interfaces. `--component-jspi` uses the same IR
program, layout and value bridge, with UTF-8 and synchronous WIT signatures.
The native Component Model async surface remains the default.

Tests cover delayed settlement, timer cancellation, Unicode across components,
overlapping calls and host promise imports. The CLI guide shows how to use
the jco options emitted alongside a JSPI component.

## Follow-up on the public IR path (2026-12-28)

The same checked signature and canonical layout now drive exports and
imports. The adapter handles fixed-width scalars, tuples, enums, flags,
imported and exported resources, async tasks, futures, streams and error results.
`@witImport` declares host functions. `--component-link` binds providers
and validates the composed world. See [the CLI guide](../../docs/cli.md#--component)
for the supported signatures, resource ownership and scheduling limits.

Set `WASMTIME` to the Wasmtime 44 executable to exercise the async and
composition cases in `tests/issue-639-component.test.ts`. The suite also
checks WIT extraction and runs synchronous bindings through jco.

## Initial implementation on the public IR path (2026-12-27)

`--component` writes a component to the usual Wasm path. The API keeps
`binary` usable as a core module and adds `component` and `wit`. The WIT
renderer is shared with the existing paths. Only component builds load
the pinned optional jco 1.17.6 peer, which supplies wasm-tools and the
Preview 1 command adapter. Library WIT uses the optional TypeScript 5.9 checker
on the same program that the compiler analyzed.

- The checker resolves each public function in the entry module, including
  aliases. One typed description determines both the WIT text and the
  adapter. Unknown types, dropped exports, collisions and unmapped imports
  fail the compile.
- A small adapter imports the optimized core's numeric exports and value
  bridge. It copies compound data through fresh memory in the packaged GC
  module. Canonical UTF-16 matches the bridge's code units. The host can
  supply UTF-8. Handles and the scratch arena are reused across calls.
- Libraries support numbers, booleans, strings, void, lists, records,
  options and tagged unions. The two tags `ok` and `err` describe an explicit
  result. Uncaught exceptions trap. See [the CLI guide](../../docs/cli.md#--component)
  for signatures and restrictions. Async library functions and resources
  were deferred in this first implementation.
- WASI commands use the Preview 2 command world extracted from the linked
  component. The GC runtime continues to use core linking internally.

Verification includes the jco WIT round-trip and execution tests in
`tests/issue-639-component.test.ts`. Manual Wasmtime 44 runs exercised
optimized and unoptimized builds, including repeated calls across memory
growth, nested records, variants, results, and a Preview 2 stdout command.

## Original scope

#600 added WIT generation. This issue adds the canonical ABI adapter that wraps the core Wasm module in a Component Model component. Required for deployment on Fastly Compute, Fermyon Spin, Cosmonic.

### Approach
1. Generate canonical ABI lift/lower functions for exported types
2. Wrap core module in a component with proper imports/exports
3. Add `--component` flag to CLI that outputs a .wasm component

## Complexity: L

## Implementation Plan

(Author: architect, 2026-05-21. Concrete plan; builds on #600's
WIT generator. Use `wasm-tools component new` as the wrapper
toolchain rather than emitting component-encoded wasm directly.)

### Entry point

- New `src/compiler/component/wrap.ts` — orchestrates the wrap.
- `src/cli.ts` — `--component` flag.
- `src/wit-generator.ts` (existing per #600) — extended for the
  canonical ABI lift/lower signatures.

### Algorithm

1. **Generate WIT** via existing `wit-generator.ts`.

2. **Compile core module** as today (produces a wasm core module).

3. **Emit adapter wasm**: per WIT export, generate a canonical
   ABI lift/lower wrapper as a small wasm function that:
   - For strings: marshals between core memory `(ptr, len)` and
     component-level `string`.
   - For records: lifts/lowers field-by-field.
   - For lists: marshals via `(ptr, len)` to the core's
     vec/array type.
   - For variants: tag dispatch.

4. **Invoke `wasm-tools component new`**: pass the core module
   + adapter wat + WIT file; receive a component-encoded wasm.

5. **CLI**: `--component` outputs the component wasm; default
   remains the core wasm.

### Canonical ABI mapping (subset)

| WIT type | Core wasm rep | Lift/lower |
|----------|---------------|------------|
| string   | `(ptr i32, len i32)` | UTF-8 bytes in core memory; lift via `string.new_utf8` |
| u32 / s32 / u64 / s64 / f32 / f64 | matching prim | identity |
| list<T>  | `(ptr i32, len i32)` | element-wise lift |
| record   | tuple of fields | per-field lift/lower |
| variant  | `(tag i32, payload)` | tag dispatch |
| option<T>| `(present i32, value)` | option encoding |
| result<T,E>| variant encoding | tag dispatch |

### Edge cases

- **String encoding**: WIT uses UTF-8; native-strings uses UTF-16.
  Convert at boundary (existing utility per #682).
- **List ownership**: canonical ABI owns the list at the boundary;
  free after marshalling. For `nativeStrings` mode, copy and
  release.
- **Resources / handles**: Component Model resources require
  per-component state; defer to Phase 2.
- **Errors**: WIT `result<T,E>` maps to wasm exception tag;
  trampoline catches and lowers to the variant encoding.

### Test plan

- New `tests/issue-639-component.test.ts`:
  - Compile a simple module with `--component`.
  - Verify the output is a valid component via
    `wasm-tools component wit <output>`.
  - Instantiate in `wasmtime` with a host that calls the
    component's exports; verify round-trip.

### Dependencies

- **#600** — WIT generation; hard prerequisite (already in flight).
- External: `wasm-tools` CLI; pin a known version.

### Risks

- **wasm-tools version churn**: component model spec is still
  evolving. Pin a tested version; CI runs against that pin.
- **Resource types** (handles): defer; document gap.
- **Async functions** in WIT: not yet stable; out of scope for
  v1.
