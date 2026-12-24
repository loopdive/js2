---
id: 8710
title: "A program is planned on top of a compiled library: the ledger starts from the library's records"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: m
feasibility: hard
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
parent: 8635
related: [8374, 8682, 8703, 8718]
---

# The ledger starts from a compiled library

First of the two pull requests of issue 8635. Its plan, on branch `claude/ir-8635-program-image` (209eba4ce2), has the reasons and the
findings of three reviews. This file holds what this pull request does.

## Problem

Every Temporal test compiles the Temporal library again: 50 s CPU without the helper file, 251 s with it (Session H, 2026-12-23).
The library is the same each time. A program should be compiled on top of the finished library, and only its own part be
built.

## Implementation Plan

**Base.** main e947ba8356 with PRs 8536, 8570, 8595, 8627, 8643 and 8644 merged in. The pull request waits until they are on main.

**What it does.** A sealed ledger gives a *prefix*: its types, functions, globals and tags in their order, with keys and digests
of the bodies, without the bodies. A second ledger opens on that prefix. Everything stays in memory; there is no stored
format, no encoder and no linker. Those are the second pull request.

| Module | Change |
|---|---|
| `src/wasm/physical/module-prefix.ts` (new) | The prefix as data, taking it from a sealed module, and the book of held resources: which are claimed, which are filled |
| `src/wasm/physical/module-reservations.ts` | Opens on a prefix. A reservation states its owner, `runtime` (default) or `program`. |
| `src/shared/contracts/text-digest.ts` (new) | `fnv1a64`, moved out of `src/emit/canonical-recgroup.ts`. No second hash. |
| `src/ir/identity.ts` | The namespace of a library's texts |
| `src/ir/prepared-program/program-consumer.ts` | Takes the prefix, hands it to the ledger |
| `src/ir/prepared-program/program-startup-adapter.ts` (new) | The start function, moved out of the consumer: the library's is called first |
| `src/compiler/ir-program-driver.ts` | `compileIrLibrary` gives the prefix; `runIrProgramDriver` takes one |
| `PreparedIrProgram.wholeRuntime` and the plans that read it | The program holds all of the runtime, from closed lists, not what its sources need |
| Producers | `program` for what belongs to one text: string constants, RegExp literals, closures, cells, generator frames, units; also for leaves only a text calls: the Math functions and the vector store helper |

**Rules of a ledger on a prefix**

- Reserving a held key returns the library's resource after comparing the descriptor without names. Another descriptor is
  `image holds another <key>`. The same key twice fails, as without a prefix.
- A `runtime` key the prefix lacks is `image lacks <key>`. Imports are such keys, so there are none.
- Filling a held resource compares and keeps the body, because later checks of the compiler read it. Another body is
  `image holds another body of <key>`. Twice fails. The linker leaves the held bodies out (second pull request).
- Positions, handles and type indices of the prefix stay. So the digest is over the body with its indices. A reference to
  something of the program has an index behind the prefix and can never be equal.
- A function reference the library declares already is not declared again.
- Not possible in a prefix, refused by name: imports, tables, elements, memories, data segments, a canonical group of types, exports,
  a start function.

**The same bodies in both.** A body is equal only if it does not depend on the program. So a library and a program on it are both
compiled with `wholeRuntime`: dispatchers for 0 to 15 parameters, all dynamic signatures, all kernel parts. A function with
more parameters that is called through a value changes the dispatcher and is refused by name.

**A library has no start and no exports.** Its startup units are in `__library_init`, under a fixed key. A program on it calls that
first. Only the driver says which of the two an emission is.

**What the program knows and the library reads.** The names a script puts on the global object are a table in a mutable global since
issue 8718. The program's start stores its own table there (`__library_values`) before `__library_init` runs. The ledger collects such
values: `fillProgramGlobal` instead of `fillGlobal`. A constant global is refused.

### Acceptance

- Unit tests of the ledger: every rule above, each with the case that must fail.
- A library is compiled up to the seal, and consumers compiled up to the seal on its prefix: one that uses nothing, one without a
  RegExp literal and without a call, one with closures, one with string and RegExp literals. Same file name as the library in one.
- Programs without a prefix are byte-identical.
- The time for the sample of issue 8635, marked "not validated". Median over half of the time from source: stop, tell the
  session lead. The sample has five files with `propertyHelper.js` and two with `temporalHelpers.js` (from Session H's list).

Quality

- No list of keys or names in the ledger. No global switch.
- No size grant for a new module.
- Each export has a user in `src`. One exception until the second pull request: `compileIrLibrary`, which the generator will call.
- A fresh review agent before `hold` is released.

## Result

All numbers are from 2026-12-23.

**With the Temporal library** (Session H's compiled library, 32 files, strict checks, on the merge with main a8997cdcec):

| | Files | CPU per file |
|---|---|---|
| Library, once | | 27.4 s, 6,069 resources |
| Plain test files that reach the seal | 19 of 22 | 7.2 to 8.7 s |
| Plain files refused: the script's global names are in `findOwn` (issue 8718) | 3 of 22 | |
| With `propertyHelper.js`, refused for the same reason | 5 of 5 | |
| With `temporalHelpers.js`, refused before emission: `super(...args)`, PR 8484 | 5 of 5 | |
| From source without a helper, for comparison (Session H) | | 41 to 66 s, mean 50 s |

"Not validated": the modules are compiled up to the seal, they do not run, and `Temporal` is not connected to them. Before the ledger
refused by name, the `propertyHelper.js` files were measured to the seal at 7559a0b534: 10.8 to 12.1 s; the median of that sample was
8.5 s. The rule for stopping (median over half of the time from source) does not apply.

**On a small library**, 176 test262 files: 110 reach the seal. In 94 of them every held body is equal, in 16 bodies differ (issue 8718). No
file lacks a runtime key. The other 66 do not compile without a library either, with the same first message.

**Programs without a library** have the same bytes. 306 test262 files (every 12th of nine directories, without async, module and
negative tests) against the base 85c6dbe536: 235 compile and start on both, no module and no outcome differs, compile time 607 s
before and 603 s after. After the review's fixes and the merge with main, 119 files again: 91 on both, no difference.

**Tests.** 155 related test files on the head before the merge: 104 of 8,101 tests fail, 98 of them on the base too. Five read the old key of
a leaf function and are changed with it; one passes when it runs alone.

**Review** (fresh context): no changed ordinary program and no wrong module on the driver's path. Fixed: programs wrote their names into the
library's records; the vector helper had a key of its source; a deferred start was ignored without startup units; the codec
dropped `wholeRuntime`; the field alone made a program a library; a library on a library had wrong digests; tests that accepted
too much. Not done here: a prefix is not checked for alterations while it stays in memory. The stored format of the second pull
request does that.

**After the merge with main and PR 8393 (2026-12-24).** The names of the global object are data (issue 8718 is on main), so a script with
names of its own compiles on a library, and a start the host calls works too. Found by the new cases: a program without any function
failed on a library. 805 rows of `scripts/prepared-byte-identity.mts` against f8fa2a2bc8 are equal, so ordinary programs have the same
bytes. Simplified: reserving and filling the start is one module instead of a part of `program-consumer.ts`, and `emissionFailed` exists
once.
