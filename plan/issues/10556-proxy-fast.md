---
id: 10556
title: Keep the proxy tag and live link test separate from the prototype walk
status: done
completed: 2026-12-30
sprint: current
assignee: ttraenkler/codex
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
goal: performance
related: [9401, 9756, 9757, 10549]
---

## Problem

The native TypeScript 5.9.3 training build for `transpileModule` entered
`js.object.is-proxy` 8,295,942 times including startup and 880 calls.
None entered the prototype walk. Even the fast return in the trained
ARM64 build saves and restores six registers in a 48-byte stack frame.
In four independent warm profiles of the combined PGO library, 147 of
5,457 interrupted program counters were inside this helper. These are
observations of a staged build and do not predict a speedup.

## Implementation Plan

- Keep one implementation in the realm builder. Remove instruction matching
  in wide-record lowering once both readers use the same helper.

- Compile a small standalone program using a proxy as a prototype and
  inspect its linear Wasm and native ARM64 helper before and after the
  change. Retain the split only if the fast path does less work.
- Keep the direct tag test and a live read of the linked flag in
  `buildIsProxyDefinition`. Use the realm's existing function reservations
  to move the walk from `inheritsFromProxy` into a separate helper in
  realms that link proxies. Keep the no-links case unchanged.
- Verify ordinary and direct proxies before the first link, changing
  prototypes, revocation, function inheritance and typed arrays in the
  standalone backends. Check code size separately from execution.

## Measurement

Compared with `5ed2ed3b177291` on an Apple M4 with Node 25.9.0 and
Homebrew Clang 22.1.8. The program was compiled with `typedEntryProgram`
and `compilePreparedBenchmark` using `NATIVE_COMPILE` and preserved names,
then `buildNativeBenchmark` at its default native -O3, without PGO.

```js
function probe(object, k) { return k in object ? object[k] : 0; }
export function batch(count, seed) {
  const ordinary = { own: 1, n: seed };
  const proxy = new Proxy({ inherited: 7 }, { get(t, k) { return t[k] + 4; } });
  const receiver = seed === 2 ? proxy : ordinary;
  if (seed === 3) Object.setPrototypeOf(ordinary, proxy);
  let total = 0;
  for (let i=0; i<count; i++) {
    total += probe(receiver, i & 1 ? "inherited" : "own");
    total += probe(receiver, "n");
  }
  return total;
}
```

With `count = 103`, the first and repeated native calls agreed with Node
for seeds 0, 1, 2, 3, 7 and -9. At 1,000 iterations, seeds 1, 2 and 3
returned 1,500, 5,500 and 9,000. The separate executables gave paired
median ratios 0.951, 0.934 and 1.001 over 24 alternating pairs per seed
and 0.970, 0.925 and 1.020 over another 48 with reversed starting order.
Each process warmed up for 12 calls, calibrated to at least 1 ms, then
reported the median of 11 samples. Operating conditions varied.

For closer pairing, linked the same LLVM text and native runtime into
two independently loaded libraries in each fresh process. Each arm ran
eight calls to `batch(1000, seed)`, checking every result. After eight
warmup pairs, recorded 64 pairs per process and six processes per seed.
Loading and execution order alternated. Values are median ratios of
after to before. Process groups are the independent repetitions.

| Receiver | Elapsed | Thread CPU | Faster pairs by elapsed | Faster processes by elapsed |
| --- | ---: | ---: | ---: | ---: |
| Ordinary | 0.94185 | 0.94264 | 279 / 384 | 5 / 6 |
| Direct proxy | 0.90516 | 0.91087 | 287 / 384 | 6 / 6 |
| Object linked to proxy | 1.00209 | 0.99962 | 182 / 384 | 2 / 6 |

The linked case has no clear effect. LLVM inlined the fast test at the
callers. ARM64 previously had 82 direct calls to the test, with three
register-pair saves and restores in the callee. It now has 78 direct
calls to the walk behind the tag and flag checks. These are static counts.

Linear Wasm grew from 267,605 to 267,662 bytes. The executable's
`__text` grew from 283,712 to 288,824 bytes (+1.80%). The executable
grew from 402,784 to 419,296 bytes. Removing the setPrototypeOf line
kept the 257,083-byte linear module byte-identical with no walk helper.
The cost of inlining in a larger module and the impact on end-to-end
TypeScript throughput remain unmeasured.

## Checks

Six selected Vitest cases passed with one worker. Two exercise ordinary,
direct, linked and revoked access in Linear and WasmGC, and check that
the live global precedes the separate walk. Four existing cases cover
proxy links, function inheritance, typed arrays and throwing traps.
Thirty-one unselected cases in those files were skipped. TypeScript,
Biome and Prettier passed on their respective scopes. Compiler boundary
inventory passed. The full architecture check still reports repository
debt, with no inventory errors.

## Integration on 3700aada43f3

The live link test from 10584 stays first. Until the first prototype link the tag
test alone answers the question. Once linked, a tail call takes the direct proxy
check and the walk together, including the cursor local. The historical numbers
above describe the earlier tag-first experiment. They do not measure this change.

## Integration on 7c947d44

The realm creates the helper once when proxy links are possible. This replaces
the separateProxyWalk rewrite from #10640 and removes two isProxy indices.
The wide-record counter now identifies the new helper and still requires the
live check to execute more often than the walk. All ten tests in
issue-10556-proxy-fast and issue-10353-wide-prototype-reads passed on this
branch. End-to-end performance remains to be measured.
