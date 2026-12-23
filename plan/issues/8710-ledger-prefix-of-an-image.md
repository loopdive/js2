---
id: 8710
title: "A program is planned on top of a compiled library: the ledger starts from the library's records"
status: in-progress
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: m
feasibility: hard
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
parent: 8635
related: [8374, 8682, 8703]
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
| Producers | `program` for what belongs to one text: string constants, RegExp literals, closures, cells, generator frames, units |

**Rules of a ledger on a prefix**

- Reserving a held key returns the library's resource after comparing the descriptor without names. Another descriptor is
  `image holds another <key>`. The same key twice fails, as without a prefix.
- A `runtime` key the prefix lacks is `image lacks <key>`. Imports are such keys, so there are none.
- Filling a held resource compares and drops. Another body is `image holds another body of <key>`. Twice fails.
- Positions, handles and type indices of the prefix stay. So the digest is over the body with its indices. A reference to
  something of the program has an index behind the prefix and can never be equal.
- A function reference the library declares already is not declared again.
- Not possible in a prefix, refused by name: imports, tables, elements, memories, data segments, a canonical group of types, exports,
  a start function.

### Acceptance

- Unit tests of the ledger: every rule above, each with the case that must fail.
- A library is compiled up to the seal, and consumers compiled up to the seal on its prefix: one that uses nothing, one without a
  RegExp literal and without a call, one with closures, one with string and RegExp literals. Same file name as the library in one.
- Programs without a prefix are byte-identical.
- The time for the sample of issue 8635, marked "not validated". Median over half of the time from source: stop, tell the
  session lead.

Quality

- No list of keys or names in the ledger. No global switch.
- No size grant for a new module.
- Each export has a user in `src`.
- A fresh review agent before `hold` is released.
