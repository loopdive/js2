---
id: 10541
title: "Write large Wasm sections without intermediate snapshots"
status: done
sprint: current
created: 2026-12-29
completed: 2026-12-29
priority: medium
reasoning_effort: medium
feasibility: easy
task_type: performance
assignee: ttraenkler/codex
area: emit
goal: npm-library-support
---

# Write large Wasm sections without intermediate snapshots

On 2026-12-29 at `94a46f0ef3149f`, re-emitting the captured TypeScript
Linear module's 56,521 pre-encoded bodies, names and three data segments
peaked at 889 MiB in a fresh Node 25.9.0 process. The code and data sections
alone contain 59,120,069 and 68,616,487 bytes. The emitter copies those
payloads into temporary snapshots, then into a growing module, then into
the returned binary.

## Implementation Plan

- In `src/emit/encoder.ts`, reuse the encoder's existing u32 lengths to
  write nested payloads directly. Keep each public result an independent
  snapshot. Avoid building a second copy of the largest sections.
- In `src/emit/binary.ts`, share the length-prefix write across ordinary,
  recorded and pre-encoded bodies. Use the actual payload offset for source
  positions and relocations. Remove duplicate length calculations.
- Check stored code and data byte for byte on both backends, measure peak
  RSS and elapsed time with the same input, and cover nested sections,
  branch hints, source maps, linking and relocation offsets in tests.
  Keep emitter measurements separate from full compiler and runtime speed.

## Result

`WasmEncoder.sized` writes one prefix for names, data, sections and bodies.
The offset it returns replaces a separate LEB width calculation. Large
sections keep their private storage until `finish()`, which returns a
fresh snapshot. Small bodies pack into the code section as before.

On 2026-12-29, for each target, six pairs of fresh Node 25.9.0 processes
alternated between the base above and this patch. Each process loaded
the raw TypeScript 5.9.3 `transpileModule` artifact, passed its bodies as
`f.code` and restored the names and data segments on an empty module with
one placeholder signature. Only `emitBinary` was timed. Peak RSS includes
the loaded fixture. Other builds ran concurrently, so wall times varied.

| Fixture | Median peak RSS, MiB | Median time, ms | Median paired time change |
| --- | ---: | ---: | ---: |
| Linear, 56,521 bodies | 805.7 → 599.2 | 877.4 → 550.7 | −39.5% |
| WasmGC, 54,027 bodies | 541.6 → 380.1 | 604.7 → 356.9 | −34.1% |

Both replay outputs matched their respective baselines byte for byte,
including the original code and data sections. A separate executable
module with both ordinary and pre-encoded bodies kept all 20 recorded
source boundaries and all five relocations across the two recording modes.

The focused run passed 115 tests in nine suites, including the Linear
program with branch hints. Targeted type checking, lint, formatting and
the function and file budget checks passed. The two emitter files together
shrank by 19 lines.
