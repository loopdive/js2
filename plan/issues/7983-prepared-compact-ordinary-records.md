---
id: 7983
title: "Keep small ordinary records in WasmGC fields until a descriptor is needed"
status: in-progress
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
