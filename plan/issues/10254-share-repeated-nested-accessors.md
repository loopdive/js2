---
id: 10254
title: Share repeated nested accessor implementations before dynamic legalization
status: in-progress
sprint: current
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
goal: npm-library-support
related: [10245]
---

## Reproduction

The generated CSSStyleProperties class in jsdom 30.0.1 contains 1,632
getter and setter pairs. Its repeated code depends on property keys and
diagnostic text. The standalone package benchmark exhausted a 12 GiB heap
in code generation on b2c03c1bcc. That observation alone does not identify
the stage or assign the failure to this class.

## Implementation Plan

- Mark ordinary nested accessors in src/ir/from-ast.ts. Partition by class
  and kind in src/ir/classes/shared-accessors.ts. Preserve closure creation,
  captures, descriptor installation and the individual function objects.
- Before dynamic legalization in src/ir/prepared-program/program-source-units.ts,
  compare complete bodies with resolved references, control flow and capture
  layout. Move only differing literal string inputs into private capture slots.
  Leave source-mapped code, uncertain cases and incompatible bodies separate.
- Compare a generated standalone workload with native Node. Verify that
  getter and setter code is shared, that side effects and exceptions agree,
  and that differing global references, constants and operations stay correct.
  Compare code size and instruction counts on the same isolated source.

## Prototype scope

Local review only. Full package validation and performance remain open.
This prototype retains the cost of initial lowering and extra capture fields
can increase the retained size of a class. A source location is never shared
across mapped sites. No release or compatibility claim follows from the sample.


## Evidence

The implementation uses the existing nested instruction walker, exact
Prepared data comparison and allocation registry. Both differential tests
pass. Of ten existing block-class controls, all eight behavioral checks
pass. Both refusal expectations fail identically with the unmodified
54cb14dc71e623 compiler and the candidate. Neither case contains accessors.

Using Node 25.9.0, Prepared standalone compiles of the same isolated first
128 CSSStyleProperties accessor pairs with synthetic surrounding bindings
produced 35,048 and 15,782 instructions respectively. Both completed 128
write/read checks. Wasm bytes fell from 632,822 to 516,380. Live heap at
the start of emission after forced GC was 330.7 versus 307.4 MB. A single
instrumented compile took 3.94 versus 3.24 seconds. These sample times do
not establish the speed of a full jsdom build.
