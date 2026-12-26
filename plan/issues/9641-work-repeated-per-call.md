---
id: 9641
title: "Large packages compile faster: five passes repeat work for every call or function"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: npm-library-support
related: [9612, 9635, 9506, 9544]
---

# #9641: Large packages compile faster: five passes repeat work for every call or function

## Problem

eslint passes all checks on the IR path and then takes longer than 14 minutes. A V8 profile of its first 870 seconds
(2026-12-26, main 848c0a7520 with #9612, 4 cores) shows work that grows with the size of the program times the number
of its functions, calls or nested blocks:

| Work | Time in eslint |
| --- | --- |
| Freezing the prepared program, a second time for the runtime form although most of it is the same objects | 65 s, both times |
| Comparing where property operations stand: the whole path of each nested block, and minified code nests deep | 17 s |
| Writing the types of the arguments of each call as text | 16 s |
| Looking through all sources for a script variable named like a built-in, for the top level of each source | 14 s |
| Looking through all property operations for each family of built-ins | 7 s |

## Implementation Plan

- `src/ir/program/data.ts`: `freezePreparedIrRuntimeValue` takes what the value was made of, and skips a part that is
  the same object at the same place. `program-prepare-ir.ts` passes the frozen program for the runtime form.
- `native-object-access-requirements.ts`: `samePath` walks two paths up to the first pair that is known to be equal.
- `abi-signatures.ts`: `preparedIrTypeKeys` spells each type once, for the calls of `nativeCallAbiBindings`.
- `source-dynamic-contracts.ts`: the script variable is looked for once per program.
- `native-realm-requirements.ts`: sets of the keys, built-ins and operations in use instead of a search per family.
- Not here: the repeated rounds of the clean-up passes (#9544) and the census of instructions (#9506).
- Code quality: no new module, each change in the function that did the work.
- Acceptance: `tests/issue-9641.test.ts`; the programs of `scripts/prepared-byte-identity.mts` stay byte-identical.

## Result

`react-dom/client` (20 MB of Wasm, same size on both): 313 s before, 299 s after, one compile each, both at the same time
on 4 cores (2026-12-26, base main 848c0a7520 with #9635). The gain is larger the more functions and calls a program has;
eslint is measured once #9612 is on main as well.
