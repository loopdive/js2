---
id: 8317
title: "Preserve an existing writable global across Annex B block publication in eval"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7363, 7980, 8042]
assignee: "ttraenkler/codex"
---

# Existing writable global in a script eval

At 0e4c7c7c2a6a the standalone IR passes 96 of 160 ES5 Annex B global eval files.
All 16 existing-global-update cases refuse the original eval binding after a data property definition.
Prove the prefix cannot replace eval and the block can publish through ordinary Set.
Keep descriptor attributes and reject unknown setup effects, shadowed bindings and accessors.
Check direct and indirect eval against Node and run ES5 and ES2015 controls.

## Implementation Plan

Keep the proof in ir/eval/block-publication and pass the exact setup and eval sites to the existing
admission checks. Share inertSetup and keyedDescriptorDefinition instead of duplicating prefix and
descriptor parsing. Retain the global observation and binding conflict checks. Confine any global
alias to the proven setup. Require independent refusal controls and no change to lowering or harnesses.

## Validation

On 0e4c7c7c2a6a with Test262 b363f29d3c43, the 160 ES5 Annex B global eval cases
go from 96 to 112 passes. All 16 changed files execute on verified standalone IR.
All 54 ES2015 eval-code verdicts are unchanged (26 passes, 15 compile errors and 13 runtime failures).
The 48 ES5 compilation failures outside the update group remain open.
The 19 focused tests include Node comparisons, wrong answers, protected properties,
rebinding, escaping references and reads of hoisted suffix variables through sloppy receivers.
