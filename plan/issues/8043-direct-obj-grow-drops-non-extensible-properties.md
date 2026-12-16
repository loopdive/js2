---
id: 8043
title: "Direct pipeline: growing a sealed / non-extensible object's property table deletes all its properties"
status: done
sprint: Backlog
created: 2026-12-16
updated: 2026-12-16
completed: 2026-12-16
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

## Owner decision (2026-12-16, Thomas)

Option (b): fix **standalone only**. The JS-host (gc) output stays
byte-identical and keeps the bug until that lane is retired. The fix uses the
Prepared grow (`buildOrdinaryObjectGrowDefinition`, #7821/#8001) and selects
it only on the no-host targets; the old replay body stays for gc only, with a
comment that names #8043 and this decision.

## Implementation Plan

- **Module:** the `__obj_grow` registration in `src/codegen/object-runtime.ts`;
  doc comments in
  `src/runtime/wasmgc/values/ordinary-object-storage-bodies.ts`.
- **Reuse:** when `ctx.targetProfile.environment !== "javascript"` (standalone,
  wasi), register `__obj_grow` from `buildOrdinaryObjectGrowDefinition`
  (`ordinary-object-storage-definitions.ts`), the same body the Prepared
  backend fills. It moves the existing `$PropEntry` structs into a doubled
  table by `__obj_hash` + linear probe, so it skips `__obj_insert`'s
  extensibility gate, keeps `seq` and both accessor halves, and leaves `count`
  unchanged (in the direct runtime `count` is the number of live entries:
  delete decrements it). No new grow body is written.
- **gc:** the JS environment keeps `buildOrdinaryObjectGrowBody` unchanged.
  Its locals move next to it as `buildOrdinaryObjectReplayGrowDefinition`
  (`ordinary-object-storage-definitions.ts`), so both arms have the same
  `{ locals, body }` shape and `__obj_grow` is one `registerNative` call
  (`ensureObjectRuntime` shrinks instead of needing a budget grant). Its doc
  comment says it is gc-only, names #8043 and the owner decision, and says to
  delete it with the lane. The stale insert-body comment is updated.
- **Not done:** skipping the grow on an update in `__extern_set` /
  `__extern_set_own`. It is an optimisation, not needed for correctness once
  the grow relocates, and would change gc bytes.
- **Code-quality criterion:** no new grow implementation; the no-host
  targets and the Prepared path share one body; the gc body is the only
  other one, and it is marked for removal.

## Acceptance criteria

- The reproductions above match node on `--target standalone`
  (preventExtensions, seal, freeze; 5 and 11 keys; new key and existing key;
  through `__extern_set` and `__extern_set_own`).
- `--target gc` (and `web` / `node`) output is byte-identical to main.
- No ES5 IR test262 regression in the Object integrity subset.

## Result

- Test: `tests/issue-8043-standalone-nonextensible-grow.test.ts`. Two rows run
  one standalone program each (all 12 cases, with and without a module-level
  `Object.freeze` that routes writes through `__extern_set_own`; each object
  also has an accessor property) and compare with node. A third row checks
  that gc keeps the replay grow (two calls) and standalone the relocating
  grow (one call to `__obj_hash`). The first two rows fail on main and pass
  on the branch.
- gc byte identity: five probes compiled for `gc`, `web` and `node` on main
  `8705b0ba374` and on the branch have identical SHA-256. `standalone` and
  `wasi` change (wasi is the other no-host target and gets the fix too).
