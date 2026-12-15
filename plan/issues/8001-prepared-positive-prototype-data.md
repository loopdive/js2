---
id: 8001
title: "Reuse guarded prototype data hits on partially modelled builtins"
status: in-progress
created: 2026-12-15
updated: 2026-12-15
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7725, 7997, 8000]
assignee: "ttraenkler/codex"
---

# Distinguish a live descriptor from proof of absence

## Evidence

On 2026-12-15 the optimized Prepared module on main 73d584f1f2a73 (SHA-256 `337c1421d95095f6ac6f031517125a132a7d140baf89f10a37faec04e7078333`) still repeated 55,296 builtins lookups under the identifier checks alone. The arm64 and Wasm traces show that the immediate prototype was rejected before checking its current data entry. The existing general lookup consults the identity-only marker on a miss. It returns an exact stored descriptor first.

A separate binary experiment suppressed only that parent rejection. It eliminated 63,122 of 253,046 lookups across the whole warm parse. In six groups of the unchanged Acorn 8.16.0 self-parse the paired median was 6.86% faster on wall time and 6.88% faster on thread CPU, with an A/A difference of 0.25%. The module passed 23 AST and two API checks. Rebuild and validate at source level before relying on that result.

## Implementation Plan

1. In `src/runtime/wasmgc/values/hinted-data-get.ts` reuse the existing exact-key, live data descriptor return on the immediate parent. Keep the receiver's absence proof and unmodelled-property protection. Preserve the existing fallback for tombstones, string exotics, misses and accessors. Use the same helper for both hits. No name tests, speculative constant function or second lookup algorithm.
2. In `tests/issue-7725-hinted-own-data-get.test.ts` check observable mutation during coercion, own shadows, replacement and deletion, as well as a positive fast-path control and the existing unsupported-property abort. Preserve the original receiver and order of calls.
3. Compare a freshly compiled module with identical inputs and a duplicate control, historical direct Wasm and native V8. Check unoptimized and O4 ASTs, tokens, public APIs and scoped test262 verdicts. Verify JS-host samples byte for byte and ask a fresh reviewer to challenge correctness and duplication. Report warm parse performance and size separately.
