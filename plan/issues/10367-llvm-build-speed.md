---
id: 10367
title: "Avoid redundant LLVM local slots and repeat work after successful O4 retries"
status: done
completed: 2026-12-28
sprint: current
created: 2026-12-28
updated: 2026-12-28
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: compiler
goal: standalone-mode
related: [10100, 10170, 4586]
---

# Faster LLVM builds

## Implementation Plan

Use the values available at function entry and in straight-line code. Materialize a local slot only when a read can span a control-flow join. Keep initialization and all writes for those slots, including loop back edges and exception paths. Compare the LLVM input and behavior before and after the change.

Keep completed O4 builds when the only diagnostic is a successful retry that skipped an unsupported flatten pass. Preserve the warning, the tool fingerprint and the validation path. Refuse to cache timeouts, failed retries and mixed warnings. Measure cold and warm CLI runs in separate processes with identical speed settings.

Check both development and production. Pass explicit development settings through to native clang, keep the production level, and test that they never reuse each other's objects.

## Result and verification

The LLVM emitter keeps straight-line locals as values, omits untargeted block ends and branches directly to the join for an implicit else. Clang reports its version with the target list on the usual Wasm path. Native development builds use clang -O0, while production still uses -O3. The native test helper now uses the same builder as the CLI. The store retains a successful O4 retry and its warning. Other optimizer failures still cause a fresh build.

The CLI reuses LLVM objects only for the same compiler, invocation, variant and LLVM text. Rejoining a Wasm object uses the current module data. Native builds always compile the C runtime against current headers and relink. A missing compiler, unidentifiable invocation or damaged object cannot supply an answer. Prepared validation bypasses reuse.

A local development comparison on an M5 Max with Node 24.24.0 and Apple clang 21 used a string split, join and arithmetic example. The comparison started with the LLVM object cache already enabled. Each median covers four fresh CLI processes per version. Every generated program printed the expected line. With --cache-dir, -O0 went from 5.201 to 3.187 seconds cold and 1.738 to 1.642 seconds warm. For --prefer fast -O4, the warm median fell from 3.473 to 1.605 seconds. The last cold production sample set went from 5.832 to 5.619 seconds, but a prior run went in the opposite direction under varying machine load. No consistent cold production speedup was established.

The Acorn example still parsed 422 top-level statements. The LLVM input dropped from 722,738 to 680,495 lines. Tests in tests/issue-10367-llvm-build-speed.test.ts cover the generated code, control flow and cache diagnostics. Tests in tests/llvm-build-cache.test.ts cover data edits, corruption, CPU and optimization level changes, compiler identity and self-checks.
