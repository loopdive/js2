---
id: 8379
title: "Backend-neutral object operations under the IR: one runtime for WasmGC and linear memory"
status: in-progress
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: xl
complexity: XL
feasibility: hard
reasoning_effort: high
task_type: refactor
area: ir, runtime, backend
language_feature: compiler-internals
es_edition: multi
goal: ir-full-coverage
related: [1713, 1714, 1852, 2953, 2956, 3528, 4538, 4541, 7354]
origin: "Project-lead decision of 2026-12-22: a neutral layer under the IR, not a translation of the finished WasmGC module"
---

# #8379 — Backend-neutral object operations under the IR

Parent issue. It holds the decision, the inventory, the order and the measurements. Each step is its own issue and PR.

## Decision (project lead, 2026-12-22)

- IR and runtime use neutral operations: create an object, read or write a field, test a type, box or unbox a value,
  access an array or a string, call through a function value. They name no GC type and no address.
- The backend is chosen below them: WasmGC, or linear memory with QuickJS layouts where they fit.
- General optimizations (compact objects, fused property reads, numbers without boxing) run on this layer.
- The layer keeps what finished GC code has lost: escape, lifetime, field types, aliasing.
- Translating the finished WasmGC module to linear memory was a measurement prototype. It is not continued.

## Measurements of the prototype

Acorn parsing its own source, 20 warm-ups, 15 blocks, Node 25.9.0, main `a45100cc3f`, 2026-12-22. The machine was busy
(load average 36–75), so compare rows of this table with each other only. Times in ms, thread CPU unless noted.

| Variant | median | min | wall median | first parse | module compile | bytes |
|---|---|---|---|---|---|---|
| WasmGC | 38.07 | 32.67 | 38.51 | 236.7 | 13.9 | 2,979,415 |
| WasmGC, `wasm-opt -O3` | 34.67 | 29.90 | 35.52 | 173.0 | 14.8 | 2,807,541 |
| linear prototype | 45.10 | 38.89 | 46.43 | 206.7 | 2.6 | 4,298,877 |
| linear prototype, `wasm-opt -O3` | 41.49 | 35.23 | 42.29 | 118.9 | 2.1 | 3,382,579 |
| V8 | 7.20 | 6.42 | 7.43 | 25.9 | 4.5 | 230,975 |

- Corpus (`tests/dogfood/acorn-prepared-standalone-corpus.mjs --wasm`): 23/23 files and 2/2 API cases for the raw and
  the `-O3` module of both backends.
- The prototype is about 20 % slower than WasmGC once warm. It never frees memory: 8.76 MB per warm parse.
- Both backends have the same profile. The time goes into property reads and hashing, not into the memory model, so the
  gain has to come from optimizations above the backend.

## Inventory (2026-12-22, main `a45100cc3f`)

**What Prepared linear can do.** `src/ir/prepared-program/program-consumer.ts` accepts and emits for both backends.
On linear, programs over numbers and Booleans work. Every allocation is refused (`program-physical-plan.ts`,
"linear memory plan … is not materializable"), and strings, dynamic values, closures and exceptions are refused earlier
by the runtime policy or by `backend-legality.ts`. Three shapes (`{x: n}`, `[n]`, `"abc".charCodeAt(n)`) are accepted
and compile to a 48-byte module that traps. That is a defect to turn into a refusal or a working program.

**What Acorn needs.** A V8 coverage run over the compile finds 302 modules of `src/runtime/wasmgc` and
`src/backend/wasmgc` that contribute code, with 2,754 written GC operations. It is almost the whole realm, because the
standalone corpus module instantiates the realm. Counted over both directories, `struct.get`, `ref.cast`,
`any.convert_extern`, `ref.test`, `ref.as_non_null`, `ref.is_null` and `extern.convert_any` make up 68 % of the sites
(1,935 of 2,850).

**What is already neutral.** Resources are declared symbolically (`native-resource-declaration-types.ts`: a type key, not
an index). Functions and globals are named by ledger handles. Only the bodies name GC operations.

**What is missing.**

| Family | Operations | Today |
|---|---|---|
| record | new, get, set | `struct.*` |
| sequence | new, new_default, new_fixed, get, set, length, copy, fill | `array.*` |
| object | null, is_null, non_null, same, is, as | `ref.*` |
| value | from and to object, number, Boolean, small integer | `any.convert_extern`, `extern.convert_any`, `ref.i31`, box structs |
| function | value, call | `ref.func`, `call_ref` |

## Implementation Plan

### Target structure

```
IR (SSA) ─ one emitter ─┐
runtime bodies ─────────┴─► program of neutral operations ─► shared optimizations
                              │                                   │
                              ├─ WasmGC: one GC operation each    └─ facts: escape, lifetime, field types, aliasing
                              └─ linear: layouts, allocator, static data
```

- `src/wasm/model/neutral-instructions.ts` defines the operations. `NeutralInstr` is the scalar and control part of
  `Instr` plus these operations. A function that returns `NeutralInstr[]` cannot contain a GC operation or an address:
  the type checker rejects it.
- A type operand is the handle of a declared type, as it is today. It says which declaration, not how it is stored.
- The ledger (`src/wasm/physical/module-reservations.ts`) receives every body. For WasmGC it resolves neutral operations
  there, one GC operation each (`neutral-to-gc.ts`). For linear it keeps them, refuses any GC operation, and the linear
  backend lowers the sealed program as a whole.
- A body that is not neutral yet and uses a neutral part writes `neutralToGc(part)`, so what is left to do stays visible.
- A runtime module therefore moves on its own and in any order. Its proof is `scripts/prepared-byte-identity.mts` before
  and after: WasmGC output stays byte-identical.
- Bodies keep their file while they become neutral. The directory name `src/runtime/wasmgc/` is wrong once the last one
  has moved; one mechanical PR renames it then. Renaming file by file would collide with the open runtime PRs.

### Order

1. **#8380**: the operations, their WasmGC resolution in the ledger, and the string family (literals, flatten, equality).
2. **#8381**: the linear backend lowers a neutral program. A source program with string literals and `===` runs on both.
3. IR lowering emits neutral operations through one emitter for both backends; `LinearEmitter` leaves the Prepared path.
4. Values: numbers, Booleans, small integers, `undefined`, the object/value conversion.
5. Property storage and ordinary objects.
6. Function values, invocation, exceptions.
7. The rest of the realm, one family per PR: vectors and arrays, builtin functions, iterators, promises, RegExp, JSON.
8. Acorn on linear. The corpus passes without the prototype.
9. The WasmGC program passes (`src/backend/wasmgc/program/`: compact records, fused reads, number regions) move onto the
   neutral program, each with its owner. Allocation facts from the IR are attached to `record.new` and `sequence.new`
   with the first pass that reads them.
10. Measure, optimize, reclaim memory: see "Where linear memory can win".

State on 2026-12-22: steps 1 to 8 are written (#8380, #8381, #8405, #8417, #8427) and their PRs are open. Step 9 is
#8446 (the passes read neutral operations) and #8456 (linear memory runs them), after #8445 (what a function has shown
about a type is not tested again).

### Where linear memory can win (project lead, 2026-12-22)

Parity with WasmGC on Acorn is the intermediate goal. An experiment with all passes on linear memory reached it: 39.65 ms
against 37.47 ms, and 51.62 ms against 54.18 ms in a later run under more load (medians, thread CPU, each pair from one
run; #8446). After that, linear memory should win where the format of WasmGC is the limit. What follows is an
expectation, not a measurement.

1. Finish #8445, #8446 and #8456. Then measure V8, WasmGC, the prototype and `benchmarks/suites`.
2. SIMD for strings and arrays: search, comparison, skipping white space and identifiers, arrays of numbers. WasmGC cannot
   load 128 bits from a GC array. Since 2026-12-22 this belongs to the owner of this issue: search and comparison (#8493),
   loops over numbers (#8495, after #8369 and #8394). White space and identifiers gain too little from it: 0.3 % of Acorn
   (#8494, which made `trim` faster on both backends without it).
3. Small objects stored inside arrays and other objects, where aliasing and lifetime allow it.
4. Memory released together: the end of a call from the host resets the bump pointer, unless something that stays refers
   to what the call made (#8513, done).
5. Threads on a shared memory for loops whose iterations do not depend on each other. Measured first (#8510).

Item 3 gets its own issue with a plan when a measurement supports it; that of item 1 does not.

To check on the way:

- **Fractional numbers in dynamic values.** Linear memory encodes one in the `JSValue` itself, without an allocation
  (`src/backend/linear/value-code.ts`). Whether that holds on every path, and what it gains over WasmGC, needs its own
  benchmark.
- **Start.** Which objects and tables can lie in the module as finished data instead of being built at start?
- **Tests for null, type and bounds.** Prove away as many as possible. A null test costs extra on linear memory, because
  address 0 does not trap.

For every measurement:

- The allocator frees nothing yet. State the memory used with each time, and do not present the gain on allocations as
  final.
- No lead is expected for dynamic property lookup and for many short-lived objects, so work does not start there.
- Rank by the benefit for JavaScript in general, not for Acorn alone. Facts (escape, lifetime, field types, aliasing)
  belong to the neutral layer. WasmGC must not get slower.

#### Measured on 2026-12-22, with #8456

Thread CPU, medians, Node 25.9.0, load average 30 to 40 from other work. Times of Acorn and `benchmarks/suites`: #8456.

**What one run allocates on linear memory** (a walk over the heap by block type):

| Program | MB | blocks | mostly |
|---|---|---|---|
| Acorn, one parse | 8.0 | 156,000 | compact records 49 % (96 bytes each), property descriptors 17 %, string headers 14 % |
| `mixed/csv-parse` | 4.8 | 117,000 | property descriptors 52 %, string headers 27 %, property tables 14 % |
| `mixed/sieve` | 34.9 | 887,000 | strings 80 %, property descriptors 14 % |
| `mixed/matrix-multiply` | 17.0 | 524,000 | strings 97 % |
| `array/reverse` | 640 | 20,000,000 | strings 100 % |

The strings of the array programs are the keys of elements: each access by number makes a string of two blocks of 32
bytes, on average 3.9 characters long in `array/reverse`. Dense elements (PR 8461, PR 8434) remove them on both backends.

**Fractional numbers.** Linear memory takes no more memory for fractions than for integers, WasmGC boxes each. For three
programs (reading and adding fields, a mean, a mix) fractions instead of integers cost WasmGC 26, 23 and 8 % more time,
linear memory 13, 17 and -1 %. WasmGC runs 344 to 946 collections per 1,000 runs with fractions and none with integers.
Linear memory still is 4 to 21 % slower than WasmGC there, because property access takes most of the time.

**Tests for null, type and bounds.** An upper bound: Acorn compiled without them, 23/23 and 2/2 each, two runs in opposite
order, ms.

| all tests | no null | no type | no bounds | none of them | WasmGC |
|---|---|---|---|---|---|
| 42.7 / 41.4 | 39.9 / 42.0 | 39.9 / 40.4 | 42.2 / 40.7 | 36.2 / 36.9 | 41.4 / 42.9 |

All together cost 13 %; one kind alone is within the noise or a little above it.

**Giving memory back.** An upper bound for item 4: after each run, everything it allocated is cleared and the bump pointer
goes back. Time against never giving back: Acorn 0.95, `csv-parse` 0.84, `split` 0.82, `concat-short` 0.57, `find` 0.81,
the other array benchmarks 0.87 to 0.90, `sieve` 0.93, the string searches 0.90 to 1.00. `array/reverse` 0.23, where new
pages for 640 MB cost more than the work.

**Start of Acorn**, each step in a new process, ms:

| | compile | instantiate | initialize | initialize, code warm | first parse |
|---|---|---|---|---|---|
| linear | 2.6 | 0.6 | 27.7 | 3.1 | 180 |
| WasmGC | 14.3 | 10.8 | 32.6 | 4.0 | 219 |

Initializing builds 3.0 MB in 10,000 blocks; 85 % are the word tables of the 33 regular expressions, which are constants.
As finished data they save up to 2.6 MB per instance and a part of the 3.1 ms. Most of a start is the engine compiling
functions at their first call, which finished data does not change.

What follows:

- Item 3 is not supported as it stands: small arrays and their storage are 3 % of what Acorn allocates. The small objects
  that cost memory are property descriptors. Compact records avoid them, but none of the 24 benchmarks gets any.
- Item 4 is worth it for memory first and for time second.

### Reused and removed

| Prototype part | Fate |
|---|---|
| value encoding, QuickJS layouts, allocator, static data, type tests | kept as the linear backend, keyed by declared types |
| GC module reader, GC instruction lowering, carrier detection by GC struct name | removed |

### Acceptance

- One runtime: no module exists per backend.
- WasmGC: byte-identical output for each migrated module; where a step changes bytes on purpose, equal test results and
  no measurable slowdown.
- Acorn on linear: 23/23 files and 2/2 API cases of the existing corpus test, Acorn's source unchanged.
- Measured against V8, WasmGC and the table above, plus `benchmarks/suites`.
- Code quality: no function has a branch on the backend outside the ledger and the backend directories; no neutral
  module imports `Instr`.

## Coordination

Shared modules are announced in PR 7526 first. The WasmGC program passes stay untouched until step 9; they see the same
instructions as before.
