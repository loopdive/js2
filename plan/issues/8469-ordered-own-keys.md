---
id: 8469
title: "Avoid rescanning the property map for every own key on the Prepared path"
status: done
completed: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [8005, 8045, 8138]
assignee: "ttraenkler/codex"
---

# Order large own-key lists without a quadratic scan

## Evidence

On 22 December 2026 the full standalone Prepared Acorn validation at [652033c](https://github.com/loopdive/js2/pull/8481) spent 89.93 seconds enumerating the keys of the 41,890-token result after tokenization. A local binary prototype with bottom-up merging took 38 ms for enumeration. This is a validation cost outside the warm parse. The selected minimum is currently recomputed by scanning the entire map for every output on main c95e8af6e901e.

## Implementation Plan

- In `buildBuiltinFunctionOwnKeys` preserve the identity-only and whole-shape guards, virtual string prefix, result vector and ordinary versus stored modes. Move stored-key ordering to a focused WasmGC value helper. Retain the allocation-free selection path on small maps.
- Compact the live entries of a large map into local scratch arrays and merge sorted runs using the existing `keyBefore` comparison. Preserve the first entry for equal ranks. Never modify the source map or read property values. Reuse the same live-entry scan and key emission on both paths. Use the existing emit idioms and keep the original builtin module smaller.
- Check mixed numeric, string and symbol keys, deletion, reinsertion, non-enumerable keys, getters and repeated enumeration against Node. Count comparisons on a large adversarial case and prove the fast path actually runs. Check ES5 and ES2015 cases that exercise enumeration. Repeat the Acorn oracle and compare warm parse, validation time and module size separately. Keep the existing standalone target and leave JS-host output untouched.

## Implementation Summary

Maps with at least 64 slots now use a stable bottom-up merge over live entries.
Smaller maps retain selection without scratch allocation. Growth and enumeration
share one tombstone-aware scan. Both orderings use the same comparison and key
emission. Scratch vectors use the argument vector type. An earlier version
used the property map type and disabled receiver specialization across the
module. The final compiler retains all 2,154 functions in the raw Acorn build.
The regression test rejects writes to the property map and counts comparisons.

Compared with main c95e8af6e901e on 22 December 2026 using Node 25.9.0,
unmodified Acorn 8.16.0 and the standalone Prepared corpus driver, a single
enumeration of the 41,890-token array after tokenization took 40.698 s on
main and 32.88 ms here. Full O4 corpus replay took 49.71 s and 4.30 s.
These are validation times, separate from parsing. The O4 module grew from
2,140,919 to 2,141,863 bytes. Both builds used the same O4 pipeline without
the unsupported flatten pass.

- Zero imports and no abort bodies. The 23 ASTs, 41,890 tokens, two API cases
  and three input changes matched. Seven further mutation probes matched Node.
- Six focused tests passed. Independent review exercised map-size boundaries,
  wrapped strings, globals and receiver layouts with positive and negative controls.
- The standalone IR runner verified all eight selected files on both revisions.
  ES5 stayed at 3/4 and ES2015 at 4/4. The same ES5 case
  `test/built-ins/Object/keys/15.2.3.14-5-16.js` reached the unsupported-value
  trap on both. No full-edition claim. Both compilers reject the retired
  JS-host target (#8057), so there are no host binaries to compare.
