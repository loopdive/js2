---
id: 7780
title: "Reject ordinary property keys of different UTF-16 lengths before flattening"
status: done
sprint: current
created: 2026-12-04
updated: 2026-12-04
completed: 2026-12-04
area: runtime
goal: backend-agnostic-ir
priority: medium
horizon: s
assignee: ttraenkler/codex
---

## Implementation Plan

Use the Prepared WasmGC ordinary-key comparison for both lookup and mutation. A search already supplies a flat string. Reject a stored string with a different UTF-16 length before flattening it. Reuse the canonical character comparison for equal lengths and the symbol-ID comparison for symbols. Compare direct delegation to the existing lazy string equality with an inline length guard on the complete Acorn module.

## Acceptance

- Execute the issued comparator with empty strings, ropes, slices, strings of equal and unequal lengths, symbols and colliding hashes. Verify an unequal-length stored rope avoids flattening.
- Preserve the direct compiler's output and the JS environment's bytes.
- Compare complete parse trees against the native Acorn oracle. Record module size separately from paired warm timings.
- Keep one key comparator shared by Prepared ordinary lookup and mutations.

## Verification

On 2026-12-04 the complete development Acorn stack produced 23/23 exact AST matches for each source variant before and after Binaryen O4. The optimized inline guard occupied 5,659,647 bytes. Delegating to string equality occupied 5,659,646 bytes. These measurements include the development stack's other compiler changes.

Against upstream `53b8df2169fa`, SHA-256 matched for all eight direct-path probes across gc, wasi, linear and standalone with ordinary and experimental-IR compilation. The new executable tests cover stored ropes, slice offsets, zero length, symbols, and a real equal-length hash collision. The unequal-length rope reaches the instrumented flatten trap on base. An equal-length rope reaches the trap on both variants.

Four related suites had the same 121 case verdicts and failure messages on base and both candidates under Node 25.9.0 (78 passed, 19 failed, 24 skipped).


On the same development stack, the control was 5,659,625 bytes. The paired warm wall-time change was −2.33% for delegation (interval −4.35% to −0.22%) and −3.59% for the inline guard (−5.30% to −2.03%). The head-to-head interval included zero. Delegation adds 21 optimized module bytes and leaves one implementation of the identity, length, cached-hash and content decisions.
