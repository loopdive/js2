---
id: 7755
title: "Prove ASCII switch-loop advances and exits in Prepared standalone"
status: done
created: 2026-12-03
updated: 2026-12-08
completed: 2026-12-08
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
goal: ir-full-coverage
related: [3673, 7754]
sprint: current
loc-budget-allow:
  - src/ir/from-ast.ts
---

# Prove ASCII switch-loop advances and exits in Prepared standalone

Acorn calls `skipSpace` 41,891 times while parsing its own 230,975-byte source.
The 14,514 calls that start on an ordinary space each see exactly one space
before the next token. Combining writes at function entry therefore saves zero
writes on this input. The opportunity is proving that a loop can exit as soon
as it reaches a token, while preserving all source-visible effects.

## Implementation

Extend the source proof from #7754 for labeled UTF-16 loops that switch on
the current code unit. Evaluate the eligible switch arms, default conditions
and short-circuit predicates for all 128 ASCII values. Encode a pure one-unit
cursor increment and a side-effect-free labeled exit in two independent
bitmaps. Leave calls, observable assignments, lexical switch bindings, escaping
code-unit locals, and unknown predicates to the ordinary lowering.

The existing standalone scanner checks the live receiver slot descriptors,
integer cursor, native string and intrinsic String method. It advances across
proved ASCII units and publishes the cursor once. An exit bitmap match or
end-of-input terminates the source loop. Otherwise the original body handles
the next unconsumed character, including line terminators, comments and
non-ASCII characters. The LOC allowance is for wiring the checked operation
in the existing large AST-to-IR lowerer. The proof and runtime stay in their
existing dedicated modules.

## Acceptance and evidence

- The Required Prepared standalone fixture compiles with zero imports. Its
  ten independent executions agree with JavaScript for advances, ordinary
  exits, newline and comment handling, Unicode, EOF, field getters, replaced
  String behavior and a non-writable cursor. An independently instrumented
  module records zero proved exits for each receiver accessor, replaced method
  or non-writable cursor case.
- The switch fixture is byte-identical across the base and candidate in the
  old standalone backend and in JS-host mode. The preceding identifier-prefix
  fixture is byte-identical in Required Prepared mode. The source planner
  rejects effectful case expressions, lexical bindings and live code-unit
  locals. A shape inventory across 53,883 Test262 files found zero candidates
  with the required while/switch/charCodeAt syntax, including escaped-identifier
  candidates. This inventory measures scope. It does not measure suite scores.
- On the integrated standalone compiler dated 2026-12-03, both raw and O4
  output reproduce all 23/23 V8 ASTs with zero imports and zero unsupported
  bodies. One emitted switch scanner attempts 49,128 proofs and proves 41,876
  whole-loop exits per self-parse. The O4 module grows by 395 bytes. The base
  public port still requires the separate exact module-storage work for Acorn's
  TokenType binding before this workload can compile there.
- Against the preceding identifier-prefix compiler, two opposite timing orders
  (seven warmups and 31 pairs each) reduced paired warm parse time by 9.18%
  and process CPU time by 9.89% under concurrent build and Test262 load. The
  warm standalone medians were 315.74 and 292.44 ms, versus 349.42 and
  325.34 ms. Direct standalone measured 117.21 and 114.38 ms and V8 measured
  6.05 and 7.16 ms. Separate integrated source compilation took 434.01 s and
  O4 optimization took 190.46 s in the original build.
- Two new warmed CPU profiles contain 26,176 samples. The share of samples in
  the body of skipSpace fell from 3.71% to 1.04%. Property reads and lookup
  now account for 23.2% of all samples.
