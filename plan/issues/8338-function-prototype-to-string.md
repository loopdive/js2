---
id: 8338
title: "Dispatch the standard Function.prototype.toString through the realm"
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
related: [8327, 7557]
assignee: "ttraenkler/codex"
---

## Function.prototype.toString on the standalone IR path

Use the realm's existing function metadata and identity dispatch. Check callability before reading the private source field from plan 8327. A proxy inherits its target's callability but must never expose the target's source. Preserve the unsupported path when there is no source and no native spelling is modeled.

## Verification

On Test262 b363f29d3c43 compare the 18 ES5 and ES2015 Function/prototype/toString files. Check method borrowing, replacement, non-callable receivers and proxies against Node. Compare broader conversion cases on the same inputs.

Against the combined parent with explicit newTarget, the focused run reached 11/18 from 0/18, including nine ES5 and two ES2015 gains. Seven ES2015 cases still refuse because the native carrier for closure captures is unavailable. The comparison with main on 266 files before adding proxy receiver unwrapping reached 233 passes (92/96 ES5 and 141/170 ES2015) from 205, without losses.
