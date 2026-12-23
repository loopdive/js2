---
id: 8242
title: "Keep declaration-only eval bindings private to their own environment"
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
related: [7363, 7842, 8240]
assignee: "ttraenkler/codex"
---


## Problem

A discarded direct or indirect eval with only lexical declarations creates fresh bindings.
Treating these as global script declarations would expose them to the caller. Materializing a
second source also ties empty classes to multi-source class admission.

## Resolution

For standalone Script entry, retain a receipt for a discarded literal eval with valid,
distinct simple lexical bindings and inert primitive initializers or empty named classes.
No binding or completion escapes. Reuse the pristine global eval proof before lowering
the site without a called initializer. Keep observable initializers, heritage, class
members, destructuring, invalid bindings and consumed completions out of this proof.

## Verification

- Compare the direct and indirect lexical environment cases against Node, including
  shadowing and the absence of leaked bindings. Check early errors and a replaced eval.
- Replay the 14 direct and indirect Test262 lexical environment files on 375e81ce7da04
  with Test262 b363f29d3c43. Six ES2015 distinct-environment files now pass from zero.
  The six temporal dead zone cases and two outer-environment reads remain separate work.
