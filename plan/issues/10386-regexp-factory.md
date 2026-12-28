---
id: 10386
title: Use a direct matcher for stable computed RegExp sources
status: done
completed: 2026-12-28
created: 2026-12-28
sprint: current
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: regexp
goal: npm-library-support
related: [10251, 10244, 8988]
---

## Measurement

On e86bbc41, Node 25.9.0, the unchanged npm compatibility standalone dynamic
lane at O4 measures strip-ansi at 0.17433 µs per operation vs 0.03343 for
Node. The regexp interpreter accounts for 71% of 6,095 CPU samples. The
same factory in ansi-regex already runs at 1.73 times Node speed after
matcher reuse. The interpreter still accounts for half of its CPU samples.
A computed pattern can survive startup in the image as interpreted code.

## Implementation Plan

- Check whether a pattern assembled from templates is eligible for the
  existing direct matcher. Reuse the literal table's static compilation
  and direct Wasm lowering for bounded candidates.
- Keep guesses separate from proofs. Guard specialization on real source
  and flags, fall through to ordinary construction on a mismatch and
  preserve all observable evaluations, fresh wrappers and lastIndex.
- Keep candidate discovery separate from lowering. Cover computed patterns,
  changed inputs, global and sticky matching, overrides and effects in
  focused tests. Recheck both unchanged npm lanes with balanced warm
  measurements, startup costs and binary sizes.
- In src/ir/regexp/regexp-factory.ts reuse the bounded trial evaluator for
  computed module constants. Intern equal primitive strings on module
  initialization in src/ir/from-ast.ts. The dynamic construct hook in
  src/ir/functions/function-object-lowering.ts still guards the real values.
- After direct matching, 61% of 4,948 strip-ansi samples fall in the
  replacement loop. In src/backend/wasmgc/resources/native-realm-regexp.ts
  check the own lastIndex descriptor once per invocation and reuse its
  entry across built-in matches. Keep writes in their original order. In
  src/runtime/wasmgc/values/regexp-test-body.ts split immutable setup and
  private capture scratch from the repeated search.
- In src/runtime/wasmgc/values/realm-regexp-replace.ts try leaving a single
  retained span as a substring when the template is empty. Allocate fresh
  output storage before joining distinct spans. Check slices and captures.
- Quality criterion: one candidate discovery helper shared by declaration
  and construction lowering, no second pattern compiler, no second object
  setter and a single copy primitive for materializing or appending spans.
- Check the saved callee against the realm's original RegExp intrinsic,
  including a control that replaces it through a live global alias and
  restores it. A constructor's spelling alone cannot prove its identity.

## Result

The bounded trial evaluator suggests a primitive pattern and flags pair
per eligible constructor site, up to eight sites per source. Only an
unchanged built-in constructor and equal primitive operands select the
literal matcher. Each evaluation creates a fresh wrapper. On a miss the
dynamic constructor receives the already evaluated arguments. The first
prototype repeated a long string comparison on every factory call and
regressed ansi-regex. Interning the equal module constant once removes
that scan without dropping the guards.

The built-in template loop reuses its private capture slots and checks
the non-configurable own lastIndex entry at its first write after
conversions. No user code runs between the writes. Empty replacement
templates can leave a single retained span as a view of immutable input.
This can keep the backing array live for the lifetime of that substring.

### Measurements, 2026-12-28

Baseline e86bbc41 and this patch, Node 25.9.0, BINARYEN_CORES=1. For each
of ansi-regex 6.6.0 and strip-ansi 8.0.0, run
`node --max-old-space-size=6144 --import tsx scripts/generate-npm-compat-report.mjs --perf-only --only PACKAGE --lane standalone-dynamic --partial-output REPORT.json --inspect-binary MODULE.wasm --lane-budget-ms 120000 --no-write`.
All four measurements selected O4 and passed the lane checksum. The final
guarded lane measured 0.4979 vs 1.3980 µs/op for ansi-regex and 0.1396
vs 0.0890 for strip-ansi (Wasm vs Node). Both were run under high load.

| Workload | Base / patch SHA-256 prefixes | Base / patch bytes | Base / patch compiler ms |
|---|---|---:|---:|
| ansi-regex | 74849dd65ce2 / 7f23eae1e8ba | 120736 / 118450 | 1568 / 4978 |
| strip-ansi | 2558cd1c6052 / 7b0b949f3afb | 75986 / 75123 | 1227 / 4259 |

The builds were separate single runs under very different machine loads.
The compiler times do not establish a compile-time trend. Recheck warm
runtime with these exact binaries and the unchanged npm native operations.
The guard changed ansi-regex by three bytes. Its paired and cold timings
below use the new binary. strip-ansi remained byte-identical by SHA-256,
so its earlier paired and cold timings still apply.
Four fresh processes for ansi-regex and six for strip-ansi alternate
the initial order. Each process runs two
instances per binary and Node in balanced order, discards 120 rounds and
measures 160 rounds of 11,000 operations at seed 4381. Both instances
match Node on 84 short checks per binary and all timed batches (7333 and
33000). Median warm µs/op below, averaging duplicate instances per round.

| Workload | Wall base / patch / Node | Patch speed vs Node | Thread CPU base / patch / Node |
|---|---:|---:|---:|
| ansi-regex | 0.4360 / 0.2300 / 0.5892 | 2.56× | 0.2830 / 0.1548 / 0.4242 |
| strip-ansi | 0.6409 / 0.1449 / 0.0762 | 0.53× | 0.3121 / 0.0928 / 0.0557 |

Median paired wall savings over 64 and 96 blocks of ten rounds with 95%
bootstrap intervals were 47.62% [45.49, 49.27] and 75.13% [73.41, 76.32].
Thread CPU savings were 45.09% and 69.92%. strip-ansi still trails Node.

Cold medians in ms over six process orders per package, with a separate
11-operation first batch. Module means Wasm compilation or Node import.
Rest includes process startup, checks and shutdown.

| Workload | Engine | Harness | Read | Module | Instance | Init | Cold 11 | Rest |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| ansi-regex | Base | 6.22 | 0.11 | 0.85 | 0.69 | <0.01 | 3.59 | 56.77 |
| ansi-regex | Patch | 7.63 | 0.12 | 0.75 | 0.70 | <0.01 | 1.86 | 68.16 |
| ansi-regex | Node | 6.85 | — | 0.92 | — | — | 0.31 | 50.14 |
| strip-ansi | Base | 4.89 | 0.21 | 0.68 | 0.59 | <0.01 | 0.95 | 42.11 |
| strip-ansi | Patch | 4.58 | 0.06 | 0.53 | 0.40 | <0.01 | 0.53 | 43.03 |
| strip-ansi | Node | 5.68 | — | 1.59 | — | — | 0.12 | 43.53 |

### Validation

All seven issue 10386 tests passed with the constructor identity check.
The two alias controls passed again after adding argument-time replacement.
28 further tests passed across issues 7700, 8988, 10251 and 10315 before
the identity check was added. The new tests compare with Node on both
WasmGC and Linear, including changed flags, lastIndex coercion and
descriptor changes, shadowing, an alias replacing the constructor while
evaluating arguments, a null constructor, exec overrides, slices and
optional captures. The instruction counter verifies
two direct searches and one dynamic compilation on a different flag.
The merge queue covers the test262 edition checks.

### Separate global-object issue

The pre-existing computed global write below fails with no factory and
no RegExp construction at all. On the script lane the setter traps in
`native-realm:builtins:unmodelled:%GlobalObject%`. A spelled alias write
instead makes the binding live and the constructor follows the replacement.
Global-object write classification is outside this change.

```js
const alias = globalThis;
const name = "Reg" + "Exp";
alias[name] = function Fake() {};
```
