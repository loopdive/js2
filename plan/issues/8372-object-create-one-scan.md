---
id: 8372
title: "One Object.create(null) source scan per program on the Prepared path"
status: done
completed: 2026-12-22
created: 2026-12-21
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
related: [8341, 3518, 7354]
# 2026-12-22: the program's proof is a field of `SourceUnitLowering`, beside `allocations` and `signatures`, and is
# made where that object is built. That is 5 lines in a file and 2 in a function that sit at their budgets. The
# review of PR 8430 chose the field over a module-level map: a budget does not choose the design.
loc-budget-allow:
  - src/ir/prepared-program/program-source.ts
func-budget-allow:
  - src/ir/prepared-program/program-source.ts::prepareIrProgramSources
---

# One `Object.create(null)` source scan per program

Step F0 of #8341. `prepareObjectCreateResolver` proved, for one unit, that the program's `Object.create(null)` calls
are the compiler library's own: it snapshotted every node of every source and walked the whole program for escapes.
`prepareSourceBuiltinResolvers` called it for every lowered unit, so the Prepared path was quadratic in program size.
Measured in #8341 on a 5,371-line program (the Temporal polyfill copy): 91.2 s of 116.9 s.

## Implementation Plan

### Root cause

The proof is of the whole program and does not depend on the unit, except for two things: which calls lie under the
unit's roots, and the node flags at the moment the unit's lowering begins (see "The flags" below).

### Target structure

- `src/frontend/builtins/prepare-object-create.ts` stays the one module of this proof.
  - `prepareObjectCreateProof(checker, sourceFiles)` replaces `prepareObjectCreateResolver`. It scans once: the
    snapshot, the escape walk and the collection of every exact call of the program. It returns
    `resolver(roots)`, the unit's view.
  - `snapshotSource(sourceFiles)` holds the snapshot and its three questions (`owns`, `current`,
    `settleTypeCached`), split out of what was one 150-line function.
  - `resolver(roots)` walks nothing and asks the checker nothing. A call is the unit's when it is one of the
    program's exact calls and has one of the roots as an ancestor.
- The proof is the field `objectCreate` of `SourceUnitLowering`, made in `prepareIrProgramSources`
  (`program-source.ts`) on the native dynamic lane; `prepareSourceBuiltinResolvers` asks it for each unit. This
  grows a file and a function that sit at their budgets (grant in the frontmatter).
- Reuse: nothing new. No duplicate removed; the per-unit copy of the scan is.

### The staleness check is kept

Every answer still runs `current() && canonical() && exactCall(call) && noEscapes()`, and `ownedRoots()`, as before.
An edit of the AST (text, position, parent, any flag but the checker's own), of the source list or of the library
declarations after the proof revokes every unit's answers, whether the unit's resolver was made before or after the
edit, and making a later unit's resolver does not bring an answer back. Before, a resolver made after an edit took a
fresh snapshot and could admit; now it refuses. No path of the compiler edits the AST between units.

The scan is once per program, but the cost is not linear: each admitted call still walks the program twice
(`current()` and `noEscapes()`), so a program with many admitted calls pays calls times program size.

### The flags

`node.flags` is part of the snapshot. The checker sets the internal `NodeFlags.TypeCached` (1 << 28) on a node whose
flow type it cached, so flags change while units are lowered. With one snapshot for the program, every later unit
saw the marks of the earlier ones as an edit and lost its admission (measured: a 40-function program grew from 43,187
to 68,318 bytes). `settleTypeCached` therefore takes that one bit as it is when a unit's resolver is made, which is
what the per-unit snapshot did for it. Every other flag stays as parsed. It is one pass over an array, not a walk.

The first version of this change settled all of `flags`. The review of PR 8430 showed that a real flag edit
(`const` to `let` on a declaration list) was then forgotten as soon as a later unit's resolver was made.

Masking the bit out instead would be simpler, but it changes output: see "Found, not changed here".

### Acceptance criteria

- Same output bytes before and after on a set of programs that includes admitted calls in late units.
- Compile time of the polyfill copy and of ten ordinary test262 files, before and after.
- Code quality: one module for the proof, no second copy of a scan, `resolver` free of walks and checker queries
  (a test counts the queries), no growth of `program-source.ts`.

## Result

Measured 2026-12-22 on main `7604be9a0b`, Node v22, a shared 4-core box at load 7 to 12. "Base" is a compiler bundle
built from main, "new" from this branch; both compile with the test262 worker's Prepared options.

**Bytes.** 61 programs and the polyfill copy: identical in all 62.

| Set | Programs | Identical |
|---|---|---|
| Forms of the call (admitted, revoked by five kinds of escape, shadowed `Object`, optional call) | 14 | 14 |
| Admitted calls in 1, 40 and 200 functions, with escape controls | 9 | 9 |
| Generated: 1 to 5 units, two or three calls each, between flow-typed statements | 24 | 24 |
| 11 test262 files with their harness, and 3 one-unit programs | 14 | 14 |
| Polyfill copy (5,381 lines, 1,769,579 bytes) | 1 | 1 |

Admission is really exercised: the 40-function program is 43,187 bytes admitted and 69,959 with an escape added.

**Time.**

| Program | Base | New |
|---|---|---|
| Polyfill copy, three runs each | 225 s, 251 s, 288 s | 97 s, 113 s, 132 s |
| 200 functions with one call each | 10.0 s | 3.7 s |
| 11 ordinary test262 files, best of three each, sum | 34.5 s | 34.6 s |

An ordinary test262 file does not get faster: with the harness it has about 60 units and the scans were small. The
gain is for large programs, which is what the library of #8341 is.

**Tests.** `tests/issue-8372-object-create-one-scan.test.ts` (5 cases). The existing
`tests/issue-3518-object-create-null-source-admission.test.ts` is moved to the new function name. Its first case
failed on main before this change (64 of 65): it asserted that the physical consumer refuses the program for
"needs runtime function materialization", and the consumer accepts it today. That assertion now expects
`accepted`; the push hook runs every changed test file, so the stale case could not stay.

## Found, not changed here

1. **Admission depends on the checker's cache.** A call is refused when the checker cached a flow type anywhere in
   the program between the start of its unit and the call. `function f(n){ var s = 0; for (…) { s += i; } … var o =
   Object.create(null); … }` is refused; the same call as the first statement is admitted. This is kept as it is,
   for byte identity.
2. **The admitted path is worse than the refused one.** An admitted call whose result is used makes the unit an
   abort body ("dynamic operation box of a non-primitive value has no Prepared intrinsic"). Minimal repro,
   standalone Prepared path, main `7604be9a0b`:

   ```js
   function f(n) { var o = Object.create(null); o.v = n; return o.v + 1; }
   var out = f(4); if (out !== 5) throw 1;
   ```

   This traps (`unreachable` in `f`, 5,853 bytes). With `var z = typeof globalThis;` appended, which revokes the
   admission, the same program returns (47,487 bytes), and its negation throws. Every test262 file is on the
   refused side, because `assert.js` reads `.constructor`. Masking `TypeCached` would move more programs to the
   admitted side and so to the trap, which is why it was not done.

Both need a decision on the admission itself (#3518), not on this scan.
