---
id: 8374
title: "Spike: compile the Temporal library once and reuse it as an image on the Prepared path"
status: in-progress
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: l
feasibility: hard
task_type: investigation
area: ir
goal: ir-full-coverage
sprint: current
related: [8341, 8372, 8339, 8455, 7354]
---

# Compile the Temporal library once and reuse it as an image

Step F2 of #8341. The question: can a Temporal library written in TypeScript be compiled once and reused, so that a
program that uses Temporal does not pay for compiling the library?

Gate: at most 2 s added CPU per program, at most 100 ms start time, the same verdicts as from source on the 54 sampled
PlainTime files, and a consumer with a `Proxy` and one with `BigInt(5)` work. The prototype code is throwaway.

## Implementation Plan

1. List the obstacles by reading. Done, below.
2. Kill test: how large is an image that holds everything the consumers may ask for, and how long does it start? Done.
3. Linking prototype: image = library and realm, one consumer, one shared runtime state, the result checked.
4. The numbers of the gate, then the library padded to its planned size, then the 54 files.

Correctness: a consumer observes nothing of the held superset (own keys, `in`, `typeof`). Quality: nothing of the
prototype is merged; the design that follows names the modules it changes.

## Base

All numbers below are from 2026-12-22 on main 999d893268 with PR 8398 (#8339) and PR 8430 (#8372) merged in, unless a
line says otherwise. The machine was shared (load 7 to 22), so CPU time is given, not wall time. The library is the
44-line PlainTime sketch of the spike, not a real library.

## Obstacles found by reading

None is hard. Each needs a decision in the design.

| Obstacle | Where | Consequence |
|---|---|---|
| What a program holds is decided by walking its source, names included | `programObjects` | The image is compiled with that decision forced to a fixed set |
| Facts that take something away: a `d`-flag literal switches `exec` off, naming `Symbol` without holding it | `regexpUnbuiltMatchParts`, `namesUnheldSymbol` | Compile such a consumer from source, or fix the gap first |
| Whole-module passes after emission | `finalizeInternalGcProgram` | Off for image programs: slower code, the same behaviour |
| Tables with one arm per consumer item | `__call_fn_method_N`, `__regexp_create_matcher` | Reserved slots that the consumer fills |
| The script's own properties of the global object are data in the realm | realm fill | Belongs to the consumer's initialisation |
| Reservation order mixes library and consumer | `materializePhysicalProgram` | The image reserves first |

A linear-memory image is out of scope: PRs 8428 and 8443 number types by interval over the whole program, so it would
need reserved ranges.

## Which names the consumers spell

Scan of all 6,607 Temporal test files (`built-ins/Temporal` and `intl402/Temporal`, without `_FIXTURE` files), harness
included, with the compiler's own source walk and no compile. "Is this global untouched" was approximated by "no
top-level declaration has the name". On the 8 files of a 17-file sample that the compiler accepted, the scan missed
nothing the compiler held and named some extra, because the compiler drops unused harness functions first.

- 20 object families, 30 method names read as values, 17 `Object` statics.
- 89 distinct combinations; the 10 most common cover 5,868 files.
- No file needs a `d`-flag fallback.

## Kill test: passed

A throwaway hook forces the held set. The program is the library plus a consumer that checks its own result. Start is
compile plus instantiation in a fresh process, median of 7.

| Image | Bytes | Start | Build CPU | Build memory |
|---|---:|---:|---:|---:|
| Union of the names, only used members | 785,983 | 57 ms | 29 s | 0.9 GB |
| Every catalog value held, `from` left out | 904,192 | 68 ms | 28 s | 1.0 GB |
| Every catalog value held, with `from` | 1,030,668 | 54 ms | 35 s | 1.3 GB |

Holding all 191 method names instead of the 30 is not possible today: 222 s CPU, 3.2 GB, 2,759,018 bytes, and V8 refuses
the module (#8455).

## Linking prototype

Added base: branch `claude/ir-8337-spread-construct` at f02798f881. The image is the library with the realm. A consumer is
compiled without the library source and linked: equal types, globals and functions become the image's, the rest is
appended, and both share one runtime state.

- Four small consumers (plain, strings, objects, collections) return, and their copies with the condition inverted throw.
  The inverted copies are needed: the first linked programs reported success although the consumer never ran.
- 1,706 of about 1,724 functions of a small consumer are the image's, byte for byte. That says nothing about the cost of
  the consumer's own functions, see the next section.
- 0.95 to 1.01 MB; start 43 to 95 ms, with one single reading of 244 ms on the busy machine that was not repeated.
- Linking and encoding: 0.35 to 0.8 s CPU.
- The consumer with `Proxy` and `BigInt(5)` aborts at `Number(value)` of a BigInt inside the library. It aborts at the same
  place when compiled from source, so this is a gap of the compiler. The two parts still have to be tested apart.
- No library-using test262 file has been linked yet.

## CPU of the consumer alone

The consumer declares the realm but builds none of its 1,700 bodies. CPU of the first compile in a fresh process, linking
not included.

| Consumer | Ordinary compile, no Temporal | Consumer, operations in place | Consumer, operations as calls |
|---|---:|---:|---:|
| small ("plain") | 1.5 s | 5.3 s | 3.2 s |
| `PlainTime/length.js` with `propertyHelper.js` | 11.5 s | 209 s | 5.4 s |

The compiler writes an operation on an unknown value out in place, once per kind of value the program may hold. An image
needs the most general facts, so every operation of the consumer pays for every kind: `verifyProperty` alone has 283,000
Wasm instructions. Fixing the facts to the most general answer therefore works only inside the image.

Where the 609,744 IR instructions of `length.js` come from under the general facts (counted while planning):

| Operation | Share | Sites |
|---|---:|---:|
| call through a value | 71.0 % | 41 |
| `new` of a value | 14.3 % | 19 |
| read of a named property | 8.5 % | 130 |
| read of a computed key | 2.1 % | 15 |
| everything else | 4.1 % | |

"Operations as calls" is a throwaway extension of the lifting of #7777: a site calls one shared function per operation. In
the third column the shared functions are declared only, since an image would hold them. The compile of `length.js` ended
in a refusal of the presentation check after emission, so its time lacks that last step (0.8 to 1.4 s in the ordinary
compile).

The same lifting in ordinary programs, without an image (one series, load about 8, first compile in a fresh process):

| Program | CPU in place | CPU lifted | Bytes in place | Bytes lifted |
|---|---:|---:|---:|---:|
| `PlainTime/length.js` (Temporal undefined) | 11.5 s | 10.7 s | 298,636 | 256,402 |
| `Array/prototype/slice/create-species.js` | 6.1 s | 5.0 s | 151,159 | 142,387 |
| `Map/prototype/forEach/iterates-values-added-after-foreach-begins.js` | 5.2 s | 3.9 s | 130,052 | 123,729 |
| `Object/defineProperty/15.2.3.6-4-100.js` | 10.7 s | 8.1 s | 299,039 | 256,934 |

The outcome of each program was the same in both forms.

## Corrections to earlier premises

- The type list that was rebuilt for every instruction check cost about 2.8 of 14.2 s in a saved profile. PR 8398
  removes it. #8448 was dropped for that reason.
- The superset consumer took 11.7 s CPU at e235dbfa0d and 5.5 s on the base above (best of 3). The difference also holds
  whatever else changed on main in between.

## Found on the way

- `10n ** 3n` ends in an internal invariant error ("exponentiation operand demoted after claim") instead of a refusal.
  Reproduce: compile `var a = 10n ** 3n; if (a !== 1000n) throw 1;` for `standalone` with
  `wholeProgram: { kind: "prepared-program-required", version: 1 }`. Seen at e235dbfa0d.
