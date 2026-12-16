---
id: 7981
title: "Reuse own and inherited data descriptors across Prepared method calls"
status: done
completed: 2026-12-15
created: 2026-12-15
updated: 2026-12-15
priority: high
horizon: m
feasibility: hard
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7354, 7725, 7756]
assignee: "ttraenkler/codex"
---

# Fixed slots for method receivers

On public main `68cde243bf24` (2026-12-15), the fused read and FindOwn took 26.20% and 12.75% of 11,784 warm CPU samples on the pinned Acorn 8.16.0 self-parse. A backend experiment on the same captured Prepared module resolved 1,930,232 reads from a receiver-owned layout. The unmodified replay reproduced the compiler binary byte for byte. Across six paired process groups it saved 9.08% of warm thread CPU, with 0.62% between identical controls. The optimized module grew by 65,146 bytes. These figures describe the experiment.

## Implementation Plan

1. Pass the certified native storage, lookup, type and invocation indices from `native-realm.ts` through the existing presentation slots into `fused-property-read.ts`. Restrict this to the closed scalar-ABI Prepared WasmGC projection.
2. In `receiver-layout.ts`, group constant reads of one saved method receiver. Select a bounded set of immutable literal keys. Reuse the fused operation and its diagnostic pair for the exact cold continuation. Keep the key and slot paired at every rewrite. No function-name or source-text matching.
3. In `receiver-layout-bodies.ts`, extend only receivers of large prototypes. A private vector stores live descriptors, never stale copies of values. Verify the own descriptor first and then at most the immediate prototype. Reuse the ordinary storage contract for growth, deletion and accessor conversion. Invalidate the same vector in place on structural changes so reentrant calls also observe them. The generic path retains all observable effects.
4. Compare with Node on mutations including an inherited getter, own shadow, deletion and reinsertion, growth, changing a method and switching receivers. Confirm direct hits with a positive control. Re-run the exact AST corpus, API tests and paired timings on uninstrumented O4 artifacts. Separate compile, startup, first parse and warm execution. Keep the JS environment and direct path unchanged.

Keep analysis separate from Wasm body generation. Reuse the existing instruction traversal and the native descriptor flags and field definitions. Leave no receiver rooted by a global. Unknown layouts retain ordinary reads.

## Implementation Summary

The closed WasmGC projection now uses the certified realm reservations to recognize constant reads of an unchanged method receiver. The planner and body builder implement the split above. Every hit loads the live value. A slot proves neither a value kind nor the identity of a callable. Replacing a method or changing a number to a string must remain observable. Unknown table writers disable the transformation. No edits to selection, the legacy emitter or the JS host were required.

A prototype-size threshold of 32 promoted 8,927 objects on one Acorn self-parse. Raising it to 128 retained all 1,930,232 direct hits on one promoted object. A small-prototype control exposed the downside of adding a miss path to every module. Programs with fewer than 128 distinct literal keys in Set operations or eight eligible reads now skip the transformation. This is a cost heuristic. Large programs can still contain small receivers, and large prototypes built in loops can miss the optimization. A shared constructor analysis could improve this choice.

On 2026-12-15 the integrated compiler and the experiment produced identical raw and O4 artifacts. The raw candidate (SHA-256 `8d5656170cb2…`) and O4 candidate (`59c4775730ca…`) each matched all 23 exact ASTs and both public APIs, with no imports. The raw Prepared compilation had no abort bodies. The O4 module grew from 2,864,854 to 2,930,000 bytes (+2.27%). Prepared compile time was 38.25 s on main and 38.64 s on the candidate. Binaryen optimization took 33.23 s and 35.58 s respectively. These are individual builds. Both used the same O4 sequence that omits the unsupported flatten pass for try_table.

### Paired full self-parse

Use `tests/dogfood/acorn-prepared-standalone-corpus.mjs` to compile the pinned driver and to verify each optimized artifact with `--wasm`. The Acorn source hash starts with `efb0124a960b`, the driver with `f2e0fb53c72a`. Run `tests/dogfood/acorn-prepared-paired.mjs` with Node 25.9.0, experimental Wasm custom descriptors and stringref, using the same options for all children. The parent records process startup, file read and hashing, module compilation or JS import, initialization, first parse, warm wall time and thread CPU separately.

The second series used six groups of fresh processes. Rotate the listed order left by zero, one and two positions, with one forward and one reverse run per rotation. Each child warms up 20 times after the first parse. In each of 15 blocks the lanes rotate and each parses twice. Report the median of the six per-group medians. For paired changes, compare each block median against the mean of the two control medians, then take medians within and across groups.

```sh
node --experimental-wasm-custom-descriptors --experimental-wasm-stringref \
  tests/dogfood/acorn-prepared-paired.mjs run.json forward \
  main=main-o4.wasm duplicate=main-o4.wasm candidate=candidate-o4.wasm \
  direct=direct-2025-o4.wasm v8=tests/dogfood/.acorn/package/dist/acorn.mjs
```

| Build | Harness ms | Module ms | Init ms | First parse ms | Warm wall ms | Warm thread CPU ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Main 68cde243, O4 | 33.03 | 9.84 | 22.03 | 144.92 | 44.73 | 43.80 |
| Identical control | 33.13 | 9.43 | 22.36 | 137.35 | 44.04 | 43.35 |
| Receiver layout, O4 | 34.48 | 9.72 | 21.68 | 140.61 | 39.83 | 39.39 |
| Historical direct Wasm 61ca065345a7 | 32.25 | 7.07 | 25.58 | 294.12 | 74.37 | 73.95 |
| Stock Acorn JS on V8 | 32.23 | 2.31 | 0.06 | 17.20 | 4.41 | 4.33 |

All six paired groups improved, by 9.21–11.30% in thread CPU. The median reduction was 10.07% (1.35% between duplicate controls) and 10.27% in wall time. Startup and first-parse results do not establish an improvement. The warm thread CPU ratio moved from 10.10 to 9.09 times V8 time. The larger goal remains open.

The test in `tests/issue-7981-prepared-receiver-layout.test.ts` compares observable outcomes with Node. A separately instrumented copy of each relevant module verifies direct hits and the ordinary continuation. Timing uses uninstrumented binaries.

### Interaction with read profiling

After merging upstream `e631b1700b22` on 2026-12-15, the compiler first fuses numeric reads, then assigns receiver slots, then trains or specializes the remaining reads. Only original owners enter profiling. The new mixed fixture checks the plain hash, exercises both slot kinds and a frequently read independent property, converts it to a getter and compares all three modes with Node. The two focused suites passed all five tests.

On the same pinned driver the plain raw binary still matched `8d5656170cb2…` byte for byte. One training self-parse on `da2d16480973…` recorded 1,636 sites, of which 390 met both thresholds and 64 were selected. Retrain on the combined compiler because earlier profiles identify a different module. Plain, training, profile-use (`00362ac3a349…`) and O4 profile-use (`d7d1332f0ecf…`) each matched all 23 ASTs and both public APIs. The O4 profile-use build is 2,937,556 bytes. The paired improvement above is for the default build alone.

Additional counters on the raw module measured [function entries after twenty warmups](https://github.com/loopdive/js2/pull/7526#issuecomment-7739210493). Compared with the pinned main control, fused property reads fell from 3,578,169 to 1,647,737 per self-parse. Ordinary own-property lookups rose from 2,140,735 to 2,178,167. Two O4 profiles of the receiver layout (17,716 samples in 96 warm parses) attributed 11.76% of samples to the fused reader itself and 14.79% to own-property lookup.
