---
id: 7604
title: "Resolve closure captures by their lexical declaration"
status: done
completed: 2026-12-07
pr: 7936
created: 2026-11-27
updated: 2026-12-03
priority: high
goal: core-semantics
related: [7603, 7590, 7684]
assignee: "ttraenkler/codex"
---

## Implementation Plan

Use one free-binding walk in `src/ir/closure-captures.ts` for direct and transitive capture discovery. A reference resolved
to a declaration inside the current function creates no environment field for a same-named outer variable. Reuse the
hoister's symbol lookup from `src/shared/binding-writes.ts` so both consumers agree on shorthand property values.
Retain the existing treatment of unresolved direct references and require resolved lexical bindings from descendant
function declarations, expressions and arrows.

The repair needs no new IR instruction, runtime helper, or capture layout. Review the walk against class heritage,
computed getter names, shorthand assignments, and a local write that shadows a read-only capture.

## Results

A closure with its own `var code` and an outer parameter named `code` now returns 105, matching Node. The prior
compiler emitted a runtime abort for a redeclaration. The two unchanged code-point helpers extracted from pinned
Acorn 8.16.0 now run in a probe whose enclosing parameter is also named `code`. The zero-import standalone WasmGC
module matches V8's checksum over the source and a suffix with paired and unpaired surrogates.

The original Test262 replay preserved all 11 exact file and variant verdicts. Four files pass, six hit runtime
abort paths, and one fails to compile. `S12.2_A3.js` still encounters its earlier independent tail-statement refusal on
main. The earlier experimental #7590 function-tail integration also carried this capture change and passed that
file in both required variants.

Adversarial review passed after retaining the existing runtime-reference classifier and the nesting boundary.
