---
id: 10584
title: "Keep the direct proxy check small before the first prototype link"
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
reasoning_effort: high
feasibility: high
task_type: performance
area: runtime
goal: performance
related: [9401, 10126]
assignee: ttraenkler/codex
---

# Direct proxy checks in ordinary programs

In native profiles of the npm programs React, Lodash, Prettier and Zod, the
proxy classifier is among the busiest routines. The ordinary non-proxy
path calls an outlined cold helper and uses a stack slot just to return false.

Use the realm's existing link flag to separate the prototype walk from the
direct carrier check. Exercise links added after warmup and direct proxies
before any links. Compare full programs from one preparation per version.

## Implementation Plan

Keep the one flag in the realm and read it on each call. Move the decision to
`buildIsProxyDefinition`. Reuse `answerAtProxy` on the linked path and
`holds` for direct checks. Keep the prototype traversal in
`inheritsFromProxy`. Avoid a new helper function, cached object state or
changes to the global branch prediction policy.

Both the carrier and the link use the physical index of the realm's reserved
proxy type. When a getter installs a proxy during a read, the next call
must see it, including on reentry. A detached chain still goes through
the ordinary traversal once the realm flag has been set.

## Verification

The four test files for 9401, 9756, 9757 and 10584 passed 36 tests. The
new test covers direct proxies, reentry through a getter, receiver identity,
trap counts and detachment on both Wasm backends. TS7, Prettier and Biome
lint passed. The review found no blocking issue. The cursor local has an
explicit name again to distinguish its index from the true result.

On Apple ARM64 with Clang 21 the React program's function 3206 used to
reserve 32 bytes of stack, spill the frame and link registers and call
`_fn_.3206.cold.1` to decide the non-proxy case. The unlinked path now
loads the flag, compares the tag and returns with no stack or nested call.
Both Wasm modules grew by three bytes. The native executable remained
18,394,416 bytes. The Acorn control produced byte-identical WasmGC and
linear modules with this change alone.

## Comparison

Unmodified React 19.3.1 bundle from js-runtimes commit
`3e3bab3d575dad4dfdfb649b2f6feac3ee8ead06`. Compiler baseline
`176baa2ebc`. Both variants built with one Prepared IR per variant,
Binaryen O3 and the exact same optimized linear bytes as input to Clang
21. Node 25.7.0 ran both WASI modules. Bun AOT 1.5.0 and Node ran the
original JS bundle. Each fresh process renders twice. Compare the second
call and check the length and checksum of both. Rotate and reverse order.

With other builds running, the initial ten pairs gave a median time ratio of
0.934 native, 0.971 linear and 1.070 WasmGC. A separate four-pair comparison
including two other compiler changes was noisy (two native wins for the
isolated patch). A final eight-pair native comparison after compilation
finished gave 729.5 to 664.5 ms, a paired 9.9% saving, 8/8 faster. Bun AOT
took 80 ms. A second design with the walk extracted into its own function
took 665.5 ms. Binaryen inlined it again and Clang saved six registers
on entry, so the extra helper is omitted.

After all three React builds finished, an eight-pair WasmGC control with
the order rotated and reversed gave a 2.77% shorter paired time (6/8).
A byte-identical copy of the control gave a 0.39% shorter time (4/8).
The earlier apparent WasmGC loss did not repeat, but this is not evidence
of a consistent WasmGC speedup. See the individual runs above.

A further eight native comparisons with a byte-identical copy of Main
gave 781 to 718.5 ms, paired 9.0% shorter, 8/8 faster. The identical
copy won 4/8 with a paired time ratio of 0.999. The full bundle still
takes more than eight times as long as Bun AOT.
