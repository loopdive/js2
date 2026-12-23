---
id: 8863
title: "Prepared path: a property access by a run-time key is one shared function"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: ir-full-coverage
depends_on: [8536]
related: [7777, 8474, 8541, 8552, 8585, 8845]
loc-budget-allow:
  # 2026-12-23 (#8863): the choice between the shared function and the access at the site belongs to the access.
  - src/ir/program/dynamic-member-access.ts
---

# #8863 — A property access by a run-time key is one shared function

`o[k]` and `o[k] = v` with an untyped receiver and key are written out at every site: every kind the receiver may hold
times every kind the key may hold, with its errors. After #8552 and #8536 that is still about 1.8 KB per site. The pilot
of #8845 found it to be what makes a library function written in JavaScript larger and slower than the built-in one.

## Implementation Plan

The mechanism of the shared conversions (#7777), operators (#8474) and constructions (#8585): the site calls a helper
symbol, the program lifts one function per symbol its sites call.

| module | change |
| --- | --- |
| `src/ir/program/dynamic-shared-member-access.ts` | new: the family of the read, the strict and the sloppy write |
| `src/ir/program/dynamic-member-access.ts` | `computedMemberAccess` calls the function or writes the access |
| `src/ir/program/shared-function-family.ts` | new: names, helper symbols and signatures of a family. It replaces the table `dynamic-object-operations.ts` wrote for the operations of an object, which would have been copied, and takes over the call of a shared function from `to-primitive-variants.ts` |

A site keeps its own access where it knows the kind of the receiver or of the key: that access is short, and a call
would repeat the tests. It also keeps a key that is a well-known symbol by its definition, because a program that reads
no symbol through a value has no such kind of key, and the function could not name it.

Quality criterion: no second copy of an access or of a function table; the decision is made in one place, for the source
sites and for `Reflect.get` and the copy of properties alike.

Acceptance: node's answers; no slower program; six sites smaller than before; no change for sites that know a kind.

## Result (2026-12-23, on `claude/linear-dense-arrays` `50686ed9d8`, Node 25.9, 4 cores)

Bytes of the unoptimized program, and time per round as the best of 14 interleaved runs (Acorn: of 25).

| program | bytes before | bytes after | before | after |
| --- | ---: | ---: | ---: | ---: |
| 1 reading function | 57,929 | 57,957 | 30.0 ns | 28.7 ns |
| 2 reading functions | 59,785 | 58,330 | 61 to 63 ns | 56 to 58 ns |
| 6 reading functions | 66,939 | 59,814 | 200 to 206 ns | 168 to 174 ns |
| 6 writing functions | 67,459 | 60,632 | 210 to 217 ns | 191 to 199 ns |
| Acorn parses its own source | 3,255,019 | 3,185,337 | 49.8 ms | 49.7 ms |

Sites that know a kind keep their bytes: loops over an index, a sort, a matrix product. Sharing these too was measured
and dropped: 3 to 7 KB more per program and 16 to 37 % more time.

The function is a fixed cost of about 2 KB per access. A program whose few sites know several kinds, but not all, grows:
one `o[i + 1]` (a number or a string) from 59,056 to 60,903 bytes. Such keys are faster all the same: a heap sort takes
0.68 of its time.

test262, standalone IR path: 953 files (half of an ES5 sample, a third of a sample of classes and iterators, and every
23rd file of Reflect, Proxy, Array, TypedArray, JSON and object, class and assignment expressions) have the same
verdict before and after (688 pass).

An independent review compared about 1,300 accesses on 40 programs with the base and V8 and found no other answer.

The linear backend runs the same programs with the same answers.

Open:

- `delete o[k]`, and `Reflect.get` and `Reflect.set` with a Receiver or an answer, are still written at the site.
- A run-time abort in a shared access is recorded for that function (`__member_get`), as in the other shared functions,
  no longer for the function that holds the site. The WebAssembly stack trace still names it.
- A program without top-level code, arrays, proxies and JSON has no shared functions at all, so its accesses stay as
  they were.

Tests: `tests/issue-8863-shared-computed-access.test.ts`.

## Merge of main (2026-12-23)

Main had added shared functions of its own (property errors, JSON's format, `super(…)` of a built-in, the numeric
operators, a sloppy `this`). They all go through `sharedCall` of `shared-function-family.ts` now; the call that
`to-primitive-variants.ts` kept is gone.
