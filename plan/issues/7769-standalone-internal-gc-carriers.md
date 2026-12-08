---
id: 7769
title: "Keep private Standalone WasmGC values as native GC references"
status: done
sprint: current
created: 2026-12-03
updated: 2026-12-08
completed: 2026-12-08
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
parent: 7684
assignee: "ttraenkler/codex"
---

# Keep private Standalone WasmGC values as native GC references

Prepared Standalone currently carries many internal JavaScript values through
Wasm's external-reference representation. A numeric-only host entry point can
parse an entire JavaScript file without exchanging an object with its host.
Keep internal values in the GC representation where the compiler can prove the
public interface and observable type relationships are preserved.

## Measured opportunity

On December 3, 2026, the Session B integration build including PR #7806 parsed
Acorn 8.16.0's 230,975-byte source as an ES2025 module on Apple M4 with Node
25.9.0. Starting with the same optimized module, one experimental artifact
converted the private representation throughout. Both sides went through the
same Wasm disassembler and assembler. Each matched all 23 full reference ASTs
and had zero imports.

Across 72 alternating four-parse blocks in four processes, the experiment took
26.0% less warm wall time (95% paired bootstrap interval 24.6–28.0%) and 25.9%
less thread CPU. It won all 72 blocks. Process medians were 132.0–143.3 ms
versus 178.8–188.4 ms for the integration control, 80.4–85.3 ms for the old
direct compiler and 4.12–4.54 ms for JavaScript on V8. The measured improvement
is specific to these artifacts. Compile time was outside the experiment.

[Coordination and measurement](https://github.com/loopdive/js2/pull/7526#issuecomment-7392307490)

## Compiler and correctness

Apply the representation choice coherently to Prepared Standalone signatures,
locals, storage, constants and operations. Keep its public interface and
its internal Wasm type tests, indirect calls and exceptions observable as
before. A private implementation type can be visible through a host-facing
reference. Scalar exports alone do not prove that the rewrite is safe.

Two previously distinct struct or function types can become identical after
normalization. A scalar-only module can expose that change by returning the
answer of a reference test. Cover this case, callable identities, exceptions,
and reference-bearing import and export boundaries with focused tests. Keep
the original representation wherever the required proof is unavailable.

Verify the source compiler with the same Acorn corpus, a paired warm timing
against its own control, official Test262 verdicts on affected sources, and
byte comparisons of the existing JS-host and direct paths.


## Implementation evidence

The emission step projects the private physical module before binary, source-map
and WAT emission. It checks imports, exports and canonical recursive groups.
Two direct-only signatures may coalesce when their identities cannot be
observed. Private exception payloads, globals, locals and structured blocks
use the same carrier.

Eight focused tests exercise the projection, refusal cases, a private exception
and the public source compiler. Thirteen existing storage and array-pop cases
passed. One took 39 seconds in isolation after its initial 35-second timeout.
Ten additional source programs produced different binaries with the same
verified results. Three pairs also exercised the failing assertion for object
exception identity, signed zero and closure identity. Direct and JS-host
Wasm and WAT controls matched their pre-change bytes.

## Landing note (2026-12-08)

The merge queue parked the first attempt on the compiler-boundaries inventory: the pass lived under the active `backend-wasmgc` layer but imports `emit/resolve-layout` and the mixed `ir/types` model. It is an encode-time projection of the finished module, so it now lives in `src/emit/internal-gc-carriers.ts` next to `resolve-layout`, classified as unmigrated `wasm-emit` debt in `scripts/compiler-boundaries.json`. Regression test: `tests/prepared-internal-gc-carriers.test.ts`.
