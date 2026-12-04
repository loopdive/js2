---
id: 7782
title: "Bring the verified standalone Acorn compiler onto main"
status: in-progress
created: 2026-12-04
updated: 2026-12-04
priority: high
feasibility: hard
reasoning_effort: high
horizon: m
sprint: current
task_type: implementation
area: compiler, ir, dogfood
goal: ir-full-coverage
related: [7684, 7685, 7774]
---

# Compile and measure the pinned Acorn module from main

At upstream commit `53b8df2169fa` on 2026-12-04, required Prepared Standalone
WasmGC compilation of Acorn 8.16.0 stops at the module binding `TokenType`.
An experimental source build parses all 23 inputs with exact AST agreement,
zero imports and zero abort bodies. Its optimized module is 5,659,625 bytes.
Neither its corpus result nor its warm parse time is an upstream measurement.

## Implementation Plan

- Integrate the reviewed module storage, function value, iterator and
  exception changes. Preserve declaration identity and storage across files.
- Exercise the parser, including named captures, Unicode properties and
  BigInt literals, against the pinned JavaScript source with the same options.
- Validate the compiler through its public required Prepared entry point.
  Keep exact field, array, BigInt and RegExp comparisons for all 23 inputs.
- Integrate reviewed WasmGC optimizations after their correctness checks.
  Compare the warm self-parse with the old direct compiler and native V8.
  Report source compilation, module compilation, initialization, harness
  overhead and cold parse separately. Record bytes and the measured revision.

## Acceptance

The compiler checked out from upstream main builds unmodified Acorn through
the standalone IR path and passes the corpus. Record the upstream revision,
artifact digest and paired warm timings. Existing edition and JS-environment
checks must pass on the combined changes.

## Integration measurements

On 2026-12-04 a three-way composition against the reviewed module, iterator and
ReferenceError changes reproduced the 21/23 baseline byte for byte
(SHA-256 `afdfa2271e209d172350df5d28830d7e6bb65d7ef93038928a2670cfabf56f77`).
The remaining failing inputs were `corpus/escapes-unicode.js` and `corpus/regex.js`.

After adding RegExp capture names, Unicode categories, and String matching, the
same pinned driver produced 23/23 exact ASTs. With the private GC carrier and
invocation changes plus the ordinary-storage, flat-string and key-comparison
changes, the raw module measured 7,083,777 bytes. Its SHA-256 was
`4979b68b1b2b9699f79b28ba4b7255531c631a13719f677d3727d7be3229b08e`.
It had zero imports and zero abort bodies. Source compilation took 627.5 s
during concurrent validation. These are local integration results from the
composed source, pending reproduction on the merged upstream revision.

The optimized 23/23 candidate measured 6,536,141 bytes (SHA-256
`0fe2e2eaec3e52e7bd4b7626ff890339ed540b17846c399188c3a58d21781d48`).
On Node 25.9.0, forward/reverse warm self-parse medians were 395.01/376.10 ms,
versus 701.01/677.82 ms before the combined physical and lookup changes. The
paired improvement was 43.33% (95% interval 41.60–45.00%). In that same run
the historical source build took 116.72/107.74 ms, direct Wasm 79.66/74.81 ms,
and native V8 5.27/4.39 ms. All times in this comparison exclude startup and
compilation. The release target still requires porting more of the fast path.

For the optimized composed candidate the Wasm optimization took 185.3 s.
Node compiled its Wasm module in 15.03/14.41 ms, initialization took
31.89/32.61 ms, and the residual process/harness overhead was 29.28/35.38 ms.
The first cold parse took 1081.63/1200.07 ms. These timings use forward/reverse
process orders and the same artifact as the warm comparison.

On the same 23-case composition, an isolated comparison of PR #7788 changed
one of 1,081 raw function bodies. The O4 control reproduced the preceding
6,536,141-byte artifact exactly. The candidate grew by 138 bytes. Both passed
all 23 AST comparisons. Forward/reverse warm medians fell from 353.91/386.54
to 279.40/307.00 ms. It won 34 of 36 paired blocks, with a median reduction of
21.11% (block-bootstrap 95% interval 20.18–21.75%). Separate instrumentation
counted 10,973,552 hash calls per self-parse before and 519,799 after.

## Verification from the combined Git source

On 2026-12-04 the public compiler API on source tree
`8dc7237df2328ff7d5139e39c87edfcd0466ba3a` compiled the pinned Acorn and
driver in 562.99 s under concurrent validation. It emitted zero imports and
zero abort bodies. The 7,081,662-byte raw module passed all 23 AST comparisons
(SHA-256 `58733ca034e5596456b8604d2ec20ddb4c70518bb1643b3e672f3b48beaf5e8d`).
Binaryen O4 took a separate 158.25 s with the standard try_table-compatible
pass list. The 6,533,665-byte optimized module passed the same 23 comparisons
(SHA-256 `00615290c8fbfc726ca26888e372b9e495da0f4e10b5abba61e7a249c7e157f2`).
Self-parse matched 32,487 AST nodes and 169,803 fields in both builds.

Upstream main `c5d74455c55a`, including PR #7814, stopped before emission on
the same input and driver. Its first diagnostic was `module binding TokenType
has no exact typed storage: not-direct`. The Acorn input SHA-256 was
`efb0124a960b34d53f9928c4926bfcfd300bb6a3d7ab64ee949b3a8bed1c7e5f`;
the generated driver SHA-256 was
`2d627d62409ca2a8d5dd6ea3d10b4826c42503e601870458d0ac4a5bf86d0d11`.

## Release review and repaired build

An ordinary object can inherit `RegExp.prototype[Symbol.match]` and provide an
own `exec`. The first combined build converted such an object to a string and
returned a different match than Node. The repaired build authenticates the
inherited matcher before conversion and preserves the receiver of the custom
`exec`. Its constructor also recognizes the unsupported RegExp-copy case before
attempting conversion. Regression tests cover the inherited protocol, an
ordinary string key, a builtin fallback on an unbranded receiver, and explicit
refusal for unsupported symbol/constructor handling.

The repaired raw module is 7,082,600 bytes with no imports or abort bodies
(SHA-256 `3ea6d3574c01c9db1e6f470e65e9859794e372ea46a58f589ad94b9200140cb1`).
Binaryen O4 produced 6,535,120 bytes in 254.9 s during concurrent validation
(SHA-256 `a4800209e4eaa9ee17b0f53774dcdb18edf02651d4146e9d7812ec80f30143ba`).
Each artifact passed all 23 AST comparisons. The earlier uncorrected Git source
also matched upstream in 42/42 raw binary comparisons over default JS-host,
forced-direct JS-host, and forced-direct standalone.
