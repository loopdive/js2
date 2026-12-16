---
id: 8035
title: "Share repeated numeric fallbacks for saved property values"
status: done
completed: 2026-12-16
created: 2026-12-16
updated: 2026-12-16
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7999, 8030, 8034]
assignee: "ttraenkler/codex"
---

# Share repeated numeric fallbacks for saved property values

## Evidence

On 16 December 2026 the standalone Prepared IR experiment following [8030](https://js2wasm.loopdive.com/dashboard/issue.html?slug=8030) still contained repeated primitive tests and fallback calls in the non-i31, non-boxed-number branch of field reads. On the experimental Acorn build, sharing those branches alone reduced the O4 module from 2,937,595 to 2,887,891 bytes. The paired median first parse improved by 6.31% across 16 process groups. Warm time changed by +0.14% within control noise. These observations concern a local stack of changes. Confirm the isolated effect against the published compiler.

## Implementation Plan

1. Reuse the standalone field-read analysis in `src/backend/wasmgc/program/receiver-paths.ts`. Track which local reads can see a write originating elsewhere, including other arms and exceptional exits. Keep any potentially visible write in its caller.
2. In `src/backend/wasmgc/program/fused-property-numbers.ts`, reuse the current signed and boxed fast paths. Share only repeated, equivalent predicates and slow conversions of a saved input whose helper signatures have been checked. Keep singletons inline. Preserve ordinary reads, evaluation order, coercion hooks and exception timing. Do not retain converted results across calls.
3. Extend the field-identity tests and add an execution test that checks both the fast path and shared fallback. Test getters, repeated mutable conversion, throw order, negative zero and non-finite numbers. Require independent review, code within existing size budgets, no source-name tests and one implementation of the read analysis.
4. Check raw and O4 standalone Acorn binaries for zero imports, complete compilation, identical ASTs, tokens and API results. Compare scoped test262 outcomes and JS-host output. Measure module size, memory, first parse and warm parse separately, with native V8 and the historical direct artifact in the same comparison.

## Isolated result on 16 December 2026

Compared with `loopdive/js2` main at `1e7ae2af41b45` (includes [PR #8119](https://github.com/loopdive/js2/pull/8119)). Only the two backend files changed in the compiler. The signed i31 and boxed-double paths stay inline. After the second matching site, a private function takes the saved value and executes the original predicate and conversion. No property access or converted value is shared. A write that another block may observe stays in the caller.

The raw module shrank from 2,949,141 to 2,932,935 bytes. O4 shrank from 2,927,502 to 2,877,805 bytes, **49,697 bytes saved** (1.70%). First parse was faster in 9 of 10 groups, with a paired median of −5.25% against the two identical controls. The paired warm change was −0.69%, within control variation. There is no demonstrated steady-state speedup.

### Measurements

Unchanged Acorn 8.16.0 parsing its own 230,975-byte source as an ECMAScript 2025 module on Node 25.9.0 ARM64. The standalone Prepared IR modules used the same O4 pipeline. The paired driver ran 10 process groups with rotating order, 20 warmups and 15 paired blocks per group, for 300 timed parses per build. Timings are medians in milliseconds. Harness startup, file read with hashing, module compilation or loading, initialization and the first parse are excluded from warm time.

| Build | Harness | Read | Load or compile | Init | First parse | Warm parse | Warm CPU |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Main | 32.407 | 1.935 | 9.697 | 21.745 | 116.672 | 27.302 | 27.313 |
| Identical main control | 31.851 | 1.484 | 9.646 | 21.317 | 111.597 | 27.271 | 27.268 |
| Shared conversions | 31.328 | 3.562 | 9.425 | 21.289 | 106.352 | 26.934 | 26.942 |
| Historical direct Wasm | 32.025 | 3.951 | 7.025 | 23.440 | 262.747 | 70.786 | 70.595 |
| Native V8 | 31.607 | 0.920 | 2.173 | 0.054 | 16.674 | 3.952 | 3.954 |

Two controlled rebuilds per version in main, candidate, candidate, main order reproduced the original raw and O4 artifacts byte for byte. Compiler times averaged 29.538 s on main and 29.501 s on the candidate. Binaryen O4 averaged 30.260 s and 29.641 s respectively. Both used the same pipeline, which omits the unsupported flatten pass for standardized `try_table`. Earlier single builds under unequal load took 32.37 s and 46.32 s in the compiler. That gap did not reproduce.

The corresponding ARM64 TurboFan dumps show that `readNumber` shrank from 47,008 to 42,080 bytes and `readWord1` from 35,752 to 34,436. Native V8 emitted 6,760 and 1,352 bytes respectively. `nextToken` stayed at 14,256 bytes in both Wasm builds. These are static instruction sizes.

The separate heap probe found 10,955,454 versus 10,956,890 allocated bytes per parse and 6,283,927 retained bytes per AST for both IR builds. The improvement is in module size, with no material heap change.

The paired driver was `tests/dogfood/acorn-prepared-paired.mjs`. The two O4 SHA-256 digests in the local `experiments8035/isolated/summary.json` are `8eb94c6caad28c0a382162468a39db95dd39afa2b84acd6161ba9f7a55fdebfd` (main) and `cb1230ec11d7e7f3b5c9566e7289ffa4a0b960e795f11a235f7776570fed2953` (candidate).

### Validation

- The instrumented O4 self-parse never entered the outlined helper. Both builds still executed 435,699 number unboxings, 852,868 truthiness checks and 227,489 calls to `js.object.get`. This explains why reducing cold code leaves the main sources of warm work intact.
- Seven tests across four files passed. The executable Wasm regression observes 42 in a different branch and counts exactly two outlined conversions. The JavaScript oracle exercises both fast and slow paths, getter replacement, repeated coercions, exceptions, negative zero and NaN.
- Standalone raw and O4 builds matched 23 ASTs and two API cases with no imports or aborted bodies. Parser and tokenizer each matched 41,890 tokens in both builds and rejected all four mutated controls per stream.
- All 185 relational test262 cases matched main in outcome, test reachability, verified compiler path and diagnostic. Both runs had 153 passes, 30 compile errors and two runtime failures. None of the 155 verified binaries changed length. These are scoped regression checks. Activation is demonstrated by the instrumented regression above.
- The JS-host comparison reproduced 15 binary hashes and 11 refusals. Independent review found no remaining blockers after reusing the ordered predicate match and adding the cross-branch execution test.
