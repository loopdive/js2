---
id: 9900
title: "Probe computed own string reads before general key conversion"
status: done
completed: 2026-12-27
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: s
feasibility: high
reasoning_effort: high
task_type: refactor
area: ir
goal: ir-full-coverage
related: [7682, 7756, 8863]
---

## Implementation Plan

Use one nullable read probe in src/ir/program/dynamic-member-access.ts
for named methods, symbol methods and computed reads. Preserve numeric
index selection, guardKeys, distinct receivers, key conversion and
the full access on misses. Check behavior and the emitted shared read
in tests/issue-7756-prepared-shared-property-read-base.test.ts.

Compare complete warm parses of unchanged Acorn on current main and
on the combined development build. Train on separate programs and
check exact syntax trees, tokens, mutations and observed effects.

## Result

One typed builder now handles the nullable result for named, computed
and symbol reads. The shared read keeps integer indices first. It can
use a string as supplied before general property key conversion. On a
miss it runs the original full access with both evaluated operands.
No second probe follows conversion. Distinct receivers and guardKeys
keep their existing treatment.

The computed read test follows the dispatcher into the general body.
It checks the order of the single probe, the index arm, conversion and
the excluded-name path. A proxy test checks observable conversion and
trap order. The clean base also fails the separate guardKeys test in
issue-9324 for a missing method name and an export by list.

On the complete runtime-loaded Acorn 8.16.0 self-parse the regular
profiled module executes 799,704 fewer Wasm operations and 95,734
fewer reference tests. Raw and O3 modules grow by four bytes. Late PGO
saves 85 bytes. The native member reader grew from 5,456 to 5,800 bytes.

On ARM64 Node 26.15.1 with separate esbuild and Axios training, 18
rotated paired groups measured a median wall reduction of 1.70% on
main (1.19 percentage points MAD) and 1.74% thread CPU. With the four
other development changes the extra 0.53% wall difference was within
control variation. The full combination took 5.267 ms against 3.272 ms
on V8, paired factor 1.584 with MAD 0.043. This is a local comparison.
Each candidate matched 23 ASTs, 41,890 tokens, two API cases and 534
mutations before optimization, after O3 and with profile guidance.
Four earlier setPrototypeOf cases remain separate.
