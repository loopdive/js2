---
id: 10539
title: Resolve enumerable own keys before walking the prototype chain in for-in
status: done
sprint: current
assignee: ttraenkler/codex
created: 2026-12-29
updated: 2026-12-29
completed: 2026-12-29
priority: high
reasoning_effort: medium
feasibility: medium
task_type: performance
area: compiler
goal: performance
---

## Problem

A program that can construct a proxy checks the entire prototype chain
before visiting each key of an ordinary object. A copy loop often checks
ownership on the destination and the source before reading the property.
Those checks can have effects, so reusing a value from the start of the
iteration would be unsound.

## Implementation Plan

Resolve the visit against the current receiver first. An enumerable own
property answers the question even with a proxy further up the chain.
Use the existing propertyIsEnumerable selector in
`src/ir/program/proxy-for-in.ts` and keep the existing logic for misses
and proxy receivers. Check each key as the loop reaches it and leave
source reads after all intervening effects.

Extend the string-key fact in `src/ir/program/prepared-value-flow.ts`
to both for-in snapshot producers. The proxy-aware helper discards
symbols before inserting a key and appends inherited for-in strings.
Other key lists, including Reflect.ownKeys, may still contain symbols.
Use the same fact for both backends and keep the prototype walk in one
place. Add no new runtime operations or loop-body matchers. Compare a
guarded copy loop with main on LLVM, linear Wasm and WasmGC. Include
inherited and deleted properties, proxies, accessors and changing checks.

## Measurement

Compared with main `94a46f0ef3149f` on arm64 macOS and Node 25.9.0. Each
batch copies an object with 26 keys once through a proxy and 70 times
directly, varying one field each time.
It skips existing destination keys and inherited source keys using
`hasOwnProperty.call`, clears one field, and reads the remaining values
only after both tests. The checksum was 4889 on every timed variant.

| Build | Warm µs per batch, main → change | Bytes, main → change |
| --- | ---: | ---: |
| Native LLVM | 150.5 → 127.0 | 507,504 → 504,544 |
| Linear Wasm | 212.2 → 181.6 | 294,819 → 285,679 |
| WasmGC | 197.9 → 165.4 | 190,244 → 183,074 |

The native executable includes the same benchmark harness on both
sides. Across 60 alternating pairs of fresh processes the median of
the paired reductions was 15.6% (49 wins). Each process used eight
warmups and eleven timed samples of at least 400 µs. The paired time
ratios were 0.844 and 0.845 in the two orders. The Wasm rows are
medians from 24 groups of four warm calls each in Node, with no
postprocessing of the Prepared module. The machine was shared. This
measures only the guarded copy loop.

The standard `NATIVE_COMPILE` configuration reproduced the timed
modules byte for byte. Across five alternating warm build pairs,
Prepared compilation took 2.91 s median on main (2.71–3.30 s) and
2.79 s here (2.21–4.15 s). The separate clang build ran once each
in 3.84 and 5.07 s. The variation precludes a build-speed conclusion.
Without the proxy the linear control stayed byte-identical (92,986 bytes).

## Verification

All 34 tests for #9116, #10457, #10462 and #10539 passed with
`IR_VERIFY_ALLOC=1`. The two backends agree with Node on trap
ordering, symbols and indices, deletion by getters, mutation during a
destination check and a replaced ownership check. The generated code
uses the enumerable selector and avoids object-to-string conversion for
the enumerated key. Prettier, Biome lint and `git diff --check` passed.
