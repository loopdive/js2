---
id: 8061
title: "Standalone dom@1: certify DOM calls across modules and dom-interaction beyond the Calendar shape"
status: ready
created: 2026-12-16
updated: 2026-12-16
priority: medium
horizon: m
feasibility: hard
reasoning_effort: high
task_type: feature
area: compiler, ir
language_feature: compiler-internals
goal: architecture
sprint: current
parent: 8057
related: [8059, 4576, 4577]
---
# #8061 — dom@1 for ordinary programs, not only the certified examples

Found by #8059 (main `8705b0ba`, 2026-12-16). `makeIrStandaloneDomCapabilityPlan`
(`src/ir/dom-capability.ts`) admits the DOM capability only when:

- every DOM call is in one source file (the plan owner check rejects
  `helpers.ts` in the playground benchmarks);
- all eight dom@1 imports are used (a program that never sets `textContent`
  gets no capability, and `document` becomes a `ReferenceError`);
- handles are typed exactly `HTMLElement` (`document.createElement("div")`
  returns `HTMLDivElement` and is rejected);
- dom-interaction@1 is used by exactly the 10-unit Calendar program.

Anything else silently compiles to `ReferenceError: document is not defined`.
The playground benchmarks example (`main`, `bench_dom`, `bench_style`) hits
the first and last rule, and also uses `removeChild`, `children[i]` and
`performance.now()`, which no capability covers.

## Implementation Plan

To be written by the owner: generalise the plan to a per-call capability
census (imports = the calls used, any subset), across the program's modules,
with subtype handles; add `Node.removeChild`, `ParentNode.children` and a
monotonic clock to the contract. Acceptance: the unchanged playground
benchmarks example runs on standalone.
