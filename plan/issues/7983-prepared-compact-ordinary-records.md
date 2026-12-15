---
id: 7983
title: "Keep small ordinary records in WasmGC fields until a descriptor is needed"
status: done
completed: 2026-12-15
created: 2026-12-15
updated: 2026-12-15
priority: high
horizon: l
feasibility: hard
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7354, 7981, 7984]
assignee: "ttraenkler/codex"
---

# Compact ordinary records from allocation to observation

The Prepared receiver layout at `998486363604` still allocates a map and one descriptor per data property for every small constructed record. The Acorn 8.16.0 self-parse produces 32,468 such objects. The constructor, field additions, reads and final stores need a single representation. Generic access must see the current object, its prototype and its ordered keys even after arbitrary reentry.

## Evidence

On 2026-12-15, the control based on main `e631b1700b22` plus the receiver layout used 24,839,882 bytes of allocation per parse and retained 16,764,429 bytes per saved tree. A private captured-module experiment using nine inline pairs, guarded negative reads and lazy descriptor materialization used 15,918,488 and 8,823,821 bytes respectively. These are medians from three fresh processes, with two allocation windows of twelve parses per process and six retained trees per process. Warm thread CPU was 37.706 ms versus 36.985 ms. The two identical controls and both prototypes ran alongside the old direct path (70.386 ms) and native JS (4.399 ms) in six paired rotations. Both prototypes passed the 23 ASTs and two public APIs before and after O4. The prototype chose three observed allocation sites. Production must choose sites from general compiler evidence. This is separate from the [17.20 ms archive](https://github.com/loopdive/js2/pull/7526#issuecomment-7716243634).

## Implementation Plan

1. In `src/backend/wasmgc/program/native-realm.ts` and `src/backend/wasmgc/program/fused-property-read.ts`, identify the actual registered source-object contracts. Restrict changes to closed scalar-ABI Prepared Standalone programs. Preserve ordinary allocation for large method receivers and unrelated allocation families. Use no benchmark identifiers, function numbers, names or input-dependent assumptions.
2. In `src/backend/wasmgc/program/compact-records.ts` and its body builders, allocate a private subtype with one authoritative value per field. Reuse the initial three-key proof or perform equivalent checks of initialized realm, receiver, prototype, hashes, collisions and extensibility before writes. Keep count and insertion sequence current. Serve data gets and sets from current fields and fall back at the first unperformed operation.
3. Before any unsupported map access, materialize descriptors with their current values and sequence exactly once, release inline references and keep the original object. Audit every map access and reject unknown writers. Preserve the receiver invalidation and read profiling contracts.
4. In `tests/issue-7983-compact-records.test.ts`, compare against native JS for inherited setters, shadowing, deletion and reinsertion, descriptor changes, aliases, equal text in distinct keys, collisions, growth, preventExtensions, enumeration, getter reentry and thrown exceptions. Check positive fast-path selection, fallback and combined profiling.
5. On a common main, measure full warm parse and memory independently using the pinned source and identical inputs. Include V8 and direct controls, compile, optimize, load, init, first parse, harness, warm CPU and wall, raw and optimized byte counts. Require AST, complete token stream, public APIs, mutation and affected-edition checks before release. Validate byte identity of the JS environment. A substantial verified memory improvement has value even if the speed gain is modest.

The [coordination thread](https://github.com/loopdive/js2/pull/7526#issuecomment-7739767259) separates storage from Session C's program-wide type and constructor facts. Unknown values stay dynamic.

## Implementation Summary

The closed Prepared WasmGC projection now reserves a private subtype with nine pairs of live key and value fields. Allocation is selected at individual call sites. The planner follows the saved prototype read back to a source closure registration, including the forwarding value entry, and looks for three to nine distinct literal receiver writes and no unresolved receiver key. Ambiguous factories, arbitrary `Object.create(p)`, ordinary empty constructors, large prototypes and programs with a final object type continue to use ordinary storage. These are cost estimates. They do not prove that the loaded function or a value still has its original identity. [Session C's constructor facts](https://github.com/loopdive/js2/pull/7526#issuecomment-7741186539) are the planned replacement for this physical scan.

Hits read the authoritative field or replace its value. Fresh groups share one live prototype walk before any write. Negative reads and additions check the live chain. A distinct key reference with a possibly equal spelling takes the original lookup. Reflection, unsupported operations, and overflow build the table once on the same object, in insertion order, and clear the private references. Growth and materialization now use the same collision probe. A training probe skips a missing table and can observe the materialized object later.

The separate native Prepared rewrite for two consecutive parameter stores also works with ordinary storage. It reuses the existing pair operation and the null-sentinel test. A miss runs both original stores in order. The first store can change or throw before the second. No JS-environment carrier changes.

### Allocation controls

An earlier experiment promoted unrelated allocations when any grouped initializer was present. Immediate reflection added 208 bytes per unrelated object. With the site filter, both `Object.create(p)` followed by `Object.keys` and an unrelated empty constructor followed by `Object.keys` retain the same 285 bytes per iteration as main, including their common retention array. A selected three-field constructor goes from 453 to 341 bytes. Immediate enumeration of that selected object still costs 661 versus 453 bytes, since both representations are needed over its lifetime. Each value is the median of three fresh Node 25.9.0 processes retaining 96,000 roots each. A new counter test distinguishes actual factory calls and verifies ordinary allocation without the optional subtype.

### Full Acorn self-parse on 2026-12-15

The reference is main `5c6807425b9d` with the receiver change. The unmodified Acorn 8.16.0 module is 230,975 bytes, SHA-256 `efb0124a960b…`. The driver hash starts with `f2e0fb53c72a`. Compile and replay with `tests/dogfood/acorn-prepared-standalone-corpus.mjs`, then use `tests/dogfood/acorn-prepared-paired.mjs` with Node 25.9.0, twenty warm-ups, fifteen two-sample blocks and six forward/reverse groups. O4 retained names and omitted Binaryen's unsupported flatten pass for try_table. A single shared-host build took 34.14 s of source compilation and 37.09 s of O4 versus 55.20 s and 37.80 s for main. These are individual costs, not a compiler speed comparison. Raw/O4 sizes moved from 2,984,455/2,933,354 to 2,990,800/2,939,242 bytes. The new hashes start with `23a6bfe01ae5` and `11d3df154aca`.

Medians in milliseconds follow. Module time is the measured load or compile phase of the reused artifact. The direct artifact is historical and has no separate build receipt here.

| Build | Harness startup | Module | Init | Cold parse | Warm wall | Warm thread CPU |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Main | 31.333 | 9.323 | 20.647 | 125.774 | 42.125 | 42.052 |
| Main duplicate | 31.067 | 9.533 | 20.751 | 130.699 | 42.338 | 42.242 |
| Selected records | 32.226 | 9.511 | 21.337 | 123.695 | 40.480 | 40.462 |
| Historical direct Wasm | 31.227 | 7.007 | 23.437 | 243.508 | 70.760 | 70.488 |
| Native JS on V8 | 30.795 | 2.222 | 0.059 | 16.774 | 3.949 | 3.929 |

Against the mean of the two main controls within each block, selected records reduced median paired wall time by 4.85% and CPU by 4.15%. All six groups improved. The duplicate differed by +0.71% wall and +0.52% CPU. Warm throughput is 0.098 times native JS on this input. The historical 17.20 ms archive has not been reproduced.

Use `node --expose-gc --experimental-wasm-custom-descriptors --experimental-wasm-stringref tests/dogfood/acorn-prepared-heap.mjs` with a validated replay report, the pinned native module or `--allocation-only` plus the historical Wasm. Force collections separately from time measurements. Three fresh processes per build each warm up 18 times, count allocated bytes in two 12-parse windows and hold six more trees live. The median allocated bytes per parse and retained bytes per tree are different quantities. Neither is peak RSS.

| Build | Allocated per parse | Retained per tree |
| --- | ---: | ---: |
| Main | 24,840,051 | 16,764,431 |
| Selected records | 14,056,720 | 8,823,820 |
| Historical direct Wasm | 23,654,605 | No retention export |
| Native JS on V8 | 5,670,302 | 3,726,469 |

Two experiments are separate from this change. A private shared-shape prototype on the broader allocation strategy retained 6,745,869 bytes per tree. A second prototype shares read provenance between numeric conversion and strict identity. It ran at 41.915 ms alone and 40.454 ms combined with selected records. Comparing the combined version directly with selected records gave −0.26% paired wall and +0.05% paired CPU. The difference is within control variation. The shared provenance can feed typed consumers without assuming that more runtime guards are profitable.

### Validation

The original and O4 artifacts each have zero imports, match 23 reference ASTs and both public APIs, with no abort bodies in the required compile. A separate driver checked all 41,890 tokenizer records and 41,890 parser token callbacks including EOF against their respective native streams, both raw and O4. Each rejected the four deliberate mutations. Six JavaScript-host programs produced byte-identical ordinary outputs. The two admitted Prepared host programs were also byte-identical, and the same four others were refused on each side.
The focused tests cover live guards, inherited setters, throwing accessors, strict writes, alias mutation, hash collisions, deletion, reinsertion, growth, reflection, enumeration and profile replay. A separate exact-manifest control across ES5, ES2015, ES2022, ES2025 and two unassigned files gave 13 passes and two unchanged compile failures (`Reflect.ownKeys` and `Set.prototype.union`). All 18 emitted binary hashes match main. None of these 15 files used the compact subtype, so positive coverage comes from the focused fixtures and Acorn. The edition gate runs in the merge queue.
