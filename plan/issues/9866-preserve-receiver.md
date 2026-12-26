---
id: 9866
title: "Keep the receiver visible in typed Prepared function versions"
status: done
completed: 2026-12-26
sprint: current
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: s
feasibility: high
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [7682, 9569]
---

## Implementation Plan

Share recognition of the zero-argument intrinsic entry receiver between
src/ir/analysis/prepared-field-regions.ts and
src/ir/analysis/prepared-guarded-exits.ts. In src/ir/passes/function-versions.ts
keep that read at entry when guessedBody wraps scalar parameters. Preserve
the order of original instructions, sites and results. Leave calls with
operands and user-defined lookalikes alone. Accept the change only with
one receiver test shared by all three consumers and no backend-specific
pattern for the boxing instructions.

Exercise the field prefix in tests/prepared-call-plan.test.ts with its
existing IR fixtures. Run tests/issue-9569-guessed-parameters.test.ts
for both backend targets.
Compare generated code, dynamic work, size, paired time and CPU on the
runtime-input Acorn self-parse. Check the AST, tokens, mutations and
both backends. Train profiles only on external programs.

## Result

The typed version keeps the installed receiver in front of parameter
boxing. One shared predicate replaced the separate field and exit tests.
Both a same-name unit and an intrinsic with an operand stay behind boxing.
The general body, argument checks and JS call order are unchanged.

On the regular Prepared standalone build against main after PR #9591,
the warm Acorn 8.16.0 self-parse executes 46,616 general property reads
instead of 59,183, with all 12,567 removed from the specialized method.
The measured reduction is in the emitted code. It does not show that
every direct version can receive a guarded call plan.

On Node 26.15.1 ARM64 with O3 and external branch profiles, nine groups
of 30 paired blocks gave 6.252 to 6.152 ms wall and 6.234 to 6.145 ms
thread CPU. Paired wall change was −1.08% with 0.87 percentage points
MAD. Control MAD was 1.79 points. This is within measurement noise.
Profiled bytes fell from 1,671,185 to 1,670,846. The method's native
body grew from 5,124 to 5,348 bytes. The next measurement should
include the extra stack traffic of that version.

49 focused tests passed. Raw, O3 and profiled O3 each matched 23 ASTs,
41,890 tokens, two API checks and 522 mutations. The four older
setPrototypeOf exclusions remain outside that sample. The separate
parameter suite failed on the same four inputs on main and this branch.
The frontend rejects a dynamic assignment to a numeric accumulator
before the versioning pass, in both standalone and linear builds.
