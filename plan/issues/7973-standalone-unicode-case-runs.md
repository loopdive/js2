---
id: 7973
title: Pin standalone Unicode casing and fix overlapping Vithkuqi runs
status: done
created: 2026-12-12
updated: 2026-12-12
completed: 2026-12-12
priority: high
horizon: s
feasibility: medium
reasoning_effort: default
task_type: bugfix
goal: ir-full-coverage
related: [7914, 3900, 5152]
sprint: current
---

# Standalone Unicode casing

The Wasm lookup binary-searches for the last run starting at or before a code point. The generator could emit interleaved runs. One run then hid valid entries in an earlier run, including 18 Vithkuqi letters in each direction. The committed data also combined Unicode 16 context properties with some Unicode 17 letter mappings.

## Implementation Plan

Encode disjoint runs from consecutive entries in the sorted mapping. Generate simple, special and contextual tables from the same Unicode 17.0 engine, matching the version used by standalone normalization. Keep the existing Wasm lookup. Share identical table rows with the frozen JavaScript-host data. Expose both inputs from the compiler foundation so that the Prepared implementation in #7914 can use the standalone tables directly.

## Verification

On main `72c230df2d15`, a dynamic standalone Wasm probe exercised all 1,114,112 code points against Node 25.9.0. Uppercase and lowercase each disagreed 21 times. Four additional lowercase probes placed each code point beside Greek sigma with and without a further cased letter. Those disagreed 73, 73, 118 and 118 times. The corrected module matched all 6,684,672 outputs, including lone surrogates. The probe's JavaScript-host module was byte-identical across builds. The regression suite [tests/issue-3900.test.ts](../../tests/issue-3900.test.ts) checks Vithkuqi, a Unicode 17 Latin pair and Greek sigma context. The separate Prepared method implementation owns the ES5 pass-rate change.
