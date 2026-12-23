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

Merged with main on 2026-12-23: a built-in function answers the NativeFunction text of #8631 (`functionSourceText`, which the conversions share). Since the realm now holds `Function.prototype.toString` wherever a conversion reads the key, a conversion recognises it by identity, and the realm can tell a deleted one from one it never held. A program that deletes some other property or names `Reflect` therefore no longer aborts; one that really deleted `Function.prototype.toString` aborts where it reads or converts through it and the realm's root holds no `toString` of its own (a program that never names `Object`); ToNumber answers NaN.

## Verification

On Test262 b363f29d3c43 compare the 18 ES5 and ES2015 Function/prototype/toString files. Check method borrowing, replacement, non-callable receivers and proxies against Node. Compare broader conversion cases on the same inputs.

Against the combined parent with explicit newTarget, the focused run reached 11/18 from 0/18, including nine ES5 and two ES2015 gains. Seven ES2015 cases still refuse because the native carrier for closure captures is unavailable. The comparison with main on 266 files before adding proxy receiver unwrapping reached 233 passes (92/96 ES5 and 141/170 ES2015) from 205, without losses.

Comparing 295 test files with main found one wrong text that `String(f)` already gave on main and `f.toString()` would have given now: a function of `Function("return 1")` showed the internal name of its declaration. It now stands under the name `anonymous`, as CreateDynamicFunction assembles it. Five test rows expected an abort for what works now, or numbered closures without the realm's caller of built-ins, which a program that spells `toString` holds.

The review by an agent with fresh context ran about 210 programs on the branch and on main. It found two defects, both after `delete Function.prototype.toString`: `f.toString` read `undefined` where main aborts, since the root's own method behind it is one the realm lacks, and `Number(f)` aborted where main answers NaN. Both are fixed and tested.
