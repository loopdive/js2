---
id: 8043
title: "Direct pipeline: growing a sealed / non-extensible object's property table deletes all its properties"
status: ready
sprint: Backlog
created: 2026-12-16
updated: 2026-12-16
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: runtime
language_feature: object-integrity
goal: correctness
parent: 7936
related: [7821, 1472]
---

# #8043 — a write to a sealed object at the grow threshold deletes all its properties

Found by the adversarial review of PR #8001 (2026-12-09, Prepared table
growth, [#7821](7821-prepared-object-table-rehash.md)). #8001 fixed the
**Prepared** grow. The **direct** (ordinary pipeline) grow still has the bug.

The direct native object runtime (`src/codegen/object-runtime.ts`) is not
JS-host-only. Both `--target gc` and `--target standalone` compile to it on
the ordinary pipeline. The JS-host lane is being sunset (CLAUDE.md,
2026-10-10), but standalone ships this code too, so this is a live
data-loss bug on the supported target.

## Reproduction (main `98753c04ab5`, 2026-12-16)

Sloppy script. With 5 own keys, the initial 8-slot table is at its 0.7 load
bound, so the next `__extern_set` grows the table first:

```js
var o = {};
for (var i = 0; i < 5; i++) o["k" + i] = i;
Object.preventExtensions(o);      // same with Object.seal
var key = "extra";
o[key] = 99;                      // sloppy: must be a silent no-op
console.log(JSON.stringify(o), Object.keys(o).length, o.k0, Object.isExtensible(o));
```

| | output |
|---|---|
| node | `{"k0":0,"k1":1,"k2":2,"k3":3,"k4":4} 5 0 false` |
| js2wasm `--target gc` | `{} 0 undefined false` |
| js2wasm `--target standalone` | same loss (the probe's `throw` on a read-back mismatch fires) |

Even **updating an existing key** loses everything, because `__extern_set`
grows before it knows whether the key is new:

```js
var o = {}; for (var i = 0; i < 5; i++) o["k" + i] = i;
Object.seal(o);
var key = "k0"; o[key] = 42;
// node: {"k0":42,"k1":1,"k2":2,"k3":3,"k4":4} 5      js2wasm gc: {} 0
```

Sweep over n = 1..24 own keys: the loss happens at n = 5 and n = 11 (the
8→16 and 16→32 thresholds) with `preventExtensions` and `seal`, on both
targets. The same thing happens when the module also contains
`Object.freeze(...)`, which routes writes through `__extern_set_own` instead.
A static-key write (`o.extra = 99`) does not reach this path and is correct.
Probes: `.tmp/probe-7997-repro.ts`, `.tmp/probe-7997-var.ts`,
`.tmp/probe-7997-upd*.ts` in the filing worktree (not committed). The
Prepared front door was not probed: a bare `compile()` through
`src/test262/test262-prepared-entry.ts` refuses the snippet.

## Cause

1. `__extern_set` (`src/codegen/object-runtime.ts`, `registerNative("__extern_set", …)`,
   grow check near the `(load + 1) * 10 >= cap * 7` comment) calls
   `__obj_grow` whenever the load bound is reached. It does this before
   `__obj_insert` and for updates as well as new keys. Its frozen gate runs
   first, but nothing checks for non-extensible objects. `__extern_set_own`
   (same file) refuses a new key on a non-extensible object before it grows,
   but it still grows on an update.
2. `__obj_grow` (`buildOrdinaryObjectGrowBody`,
   `src/runtime/wasmgc/values/ordinary-object-storage-bodies.ts`) empties the
   table (`count = 0`) and then re-adds every live entry by calling
   `__obj_insert`.
3. `__obj_insert` (`buildOrdinaryObjectInsertBody`, same file, the empty-slot
   branch) returns without inserting when `OBJ_FLAG_NONEXTENSIBLE` is set. So
   every re-added entry is dropped. The comment in that branch already says
   this. On the Prepared path, `buildOrdinaryObjectGrowDefinition`
   (`ordinary-object-storage-definitions.ts`, #7821) moves the existing
   `$PropEntry` structs into the new table without going through that gate.

## Implementation Plan

- **Module:** `src/runtime/wasmgc/values/ordinary-object-storage-*.ts` plus the
  `__obj_grow` registration in `src/codegen/object-runtime.ts`.
- **Reuse:** build the direct `__obj_grow` from the same move-the-entries
  step as the Prepared `buildOrdinaryObjectGrowDefinition`, with no call to
  `__obj_insert`. Then delete `buildOrdinaryObjectGrowBody`, its
  accessor-half copy-back (moving the entry keeps both accessor halves), and
  the stale comment in the insert body. This removes a duplicate instead of
  adding a third grow.
- **Optional, separate commit:** in `__extern_set` / `__extern_set_own`,
  grow only when the own lookup found no entry (`accEntry` null). That
  avoids a needless resize on updates. It does not replace the fix above.
- **Root test** `tests/issue-8043-*.test.ts`: for gc and standalone, and for
  `preventExtensions` and `seal`, at n = 5 and n = 11, check a new-key write
  and an existing-key write. Also check one module that contains
  `Object.freeze` (the `__extern_set_own` path). Compare key order,
  descriptors (an accessor survives), and `Object.keys` length with node.
- **gc output:** CLAUDE.md requires byte-identical gc output while the
  JS-host lane exists, and the grow body is shared, so this fix would change
  gc output. Before coding, ask the lead to choose (record the decision in
  #7526):
  - (a) make an exception: this fixes data loss and adds no host work; or
  - (b) fix standalone only and leave gc with the bug until the lane is
    retired.
  Run the equivalence gate either way.

## Acceptance criteria

- The reproductions above match node on `--target gc` and
  `--target standalone`.
- There is one grow implementation for the direct and Prepared tables, and
  `buildOrdinaryObjectGrowBody` is gone.
- No test262 or equivalence-gate regression.
