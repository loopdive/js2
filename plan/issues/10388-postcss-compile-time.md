---
id: 10388
title: "Reduce compiler work in the PostCSS standalone benchmark"
status: done
completed: 2026-12-28
sprint: current
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: compiler
goal: npm-library-support
related: [10244, 10344]
assignee: "ttraenkler/codex"
---

# Reduce compiler work in the PostCSS standalone benchmark

## Problem

The published npm report in e86bbc419395 lists PostCSS 8.5.35 as exceeding its
120,000 ms budget during code generation for both static and dynamic inputs.
The dynamic run entered code generation at 5,377 ms. The report records no
successful timing for that workload.

## Implementation Plan

- Reproduce the original three inputs to `postcss.parse(css).nodes.length` with
  Node 25.9.0, the existing standalone-dynamic driver and a 120,000 ms lane budget.
  Record setup, Prepared compilation, optimization, module size, warm execution
  and Node comparisons separately. A focused in-process run can continue past
  the deadline, so check wall time and optimization level as well as status.
- Profile the same compilation through `src/benchmarks/prepared-compile.ts`
  and identify the repeated operation and its callers. Name the owning compiler
  module and the helper to reuse here before changing code.
- Remove redundant work within that module. Preserve scope, ordering and refusal
  behavior. Keep the driver, package, inputs and budgets unchanged. Check a
  separate compiler fixture with a positive control and an observable miss.
- Rerun the same workload. Verify the three results against Node and compare
  binary hashes where the code transformation itself should be unchanged.
  Record any remaining failure explicitly.

## Local baseline and scope

On 2026-12-28 at e86bbc419395, Node 25.9.0 compiled the unchanged workload
in 55,540 ms, or 52,410 ms in a second run with the CPU profiler.
Both 6,412,289-byte raw modules were byte-identical. The optimizer had too
little time left for O1. Both modules threw during instantiation. The only
unresolved literal require in the 43-file package graph is `fs` in
`previous-map.js`. The library that provides it belongs to the separate
[private files change](https://github.com/loopdive/js2/pull/10040).

Of 28,499 samples in the profiled process, the stacks under
`assertPhysicalInstructions` include roughly 0.71 s in the setup of the
local `declared` function alone. The code creates that helper even when
the instruction has no type to resolve. This is one measurable cost among
several. The published timeout did not reproduce on this machine.

### Implementation Plan for the physical validator

- In `src/wasm/physical/validate-module.ts` share the type-kind check across
  neutral and GC operations. Keep the existing type resolver, field-index
  checks, function signature checks and full traversal at fill and seal.
  Eliminate the repeated allocation and the duplicate resource-kind error.
- Extend the neutral ledger cases in `tests/issue-8381-linear-neutral-program.test.ts`
  with valid and invalid nested operands. Measure the validator with the same
  inputs before and after. Compare full module bytes, code generation and Node
  agreement. For a separate integration run, combine the private files change
  in an isolated copy with `privateFs` enabled, leaving every operation intact.

## Results

`declaredType` now applies the same resource-kind check in both instruction
forms. Plain instructions no longer construct a local function for that check.
The neutral ledger now also rejects a nested copy from a record, a record read
on a sequence and a call through the wrong type.

On Node 25.9.0 with tsx, the focused comparison used 200,000 instructions per
run, four warmup pairs and twelve alternating measured pairs. The table shows
medians of main-thread CPU time. The paired change uses each pair's time ratio.
These are validation costs for two synthetic instruction lists.

| Input | e86bbc41 | Candidate | Paired change |
| --- | ---: | ---: | ---: |
| i32 constants | 38.512 ms | 1.749 ms | −95.0% |
| Blocks of mixed neutral and GC operations | 63.305 ms | 28.316 ms | −57.8% |

The unchanged PostCSS dynamic run on the candidate took 57,297 ms for Prepared
compilation and produced the exact baseline bytes, SHA-256
`12b45b33b2d661e1b10bc6daf66e9751aefa8c7c0b48b0147a267da1bc90d374`.
It hit the same missing module at instantiation. There is no measured speedup
for the whole compilation and no warm timing on either of those artifacts.

An isolated integration of e86bbc41, the candidate and private files at
8259ff55 enabled `privateFs: true` and `platform: "node"` on the same operation.
All three cases matched Node (1, 2 and 3 child nodes). During this run the
one-minute load exceeded 15 on ten cores. Setup took 30.96 s and Prepared
compilation 138.46 s. The in-process command completed in 173.39 s, beyond
the 120 s limit of the bounded child. The optimizer skipped every level.
The raw 9,113,705-byte module took 127.71 ms to compile and 21.49 ms to
instantiate. Nine warm paired rounds gave medians of 25.077 µs in Wasm and
0.821 µs in Node. This run checks integration only. The private filesystem
change and the package's opt-in remain separate work.

The module-reservation, neutral-program and Prepared-validator suites passed
202 of 202 tests. Prettier, Biome and `git diff --check` passed. No Test262
edition was run locally.
