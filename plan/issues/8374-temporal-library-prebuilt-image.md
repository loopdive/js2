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

## Corrections to earlier premises

- The type list that was rebuilt for every instruction check cost about 2.8 of 14.2 s in a saved profile. PR 8398
  removes it. #8448 was dropped for that reason.
- The superset consumer took 11.7 s CPU at e235dbfa0d and 5.5 s on the base above (best of 3). The difference also holds
  whatever else changed on main in between.

## Found on the way

- `10n ** 3n` ends in an internal invariant error ("exponentiation operand demoted after claim") instead of a refusal.
  Reproduce: compile `var a = 10n ** 3n; if (a !== 1000n) throw 1;` for `standalone` with
  `wholeProgram: { kind: "prepared-program-required", version: 1 }`. Seen at e235dbfa0d.
