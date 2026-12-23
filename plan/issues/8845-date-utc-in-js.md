---
id: 8845
title: "Pilot: Date.UTC written in JavaScript and compiled by the compiler itself"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: ir, runtime
language_feature: date
goal: ir-full-coverage
related: [7666, 7809, 8154, 8621]
# 2026-12-23: four lines that pass the injected library lowering to the row and helper bodies the file already fills.
loc-budget-allow:
  - src/backend/wasmgc/resources/native-source-objects.ts
---

# #8845 — Pilot: Date.UTC in JavaScript

About a third of the lines the Prepared path reaches are the JavaScript standard library, written by hand as Wasm or IR
instruction lists. The project lead asked (2026-12-23) to try one small part as JavaScript that the compiler compiles
itself, and to measure size and speed before any decision on the rest.

## Implementation Plan

The Math library is already written that way (`src/stdlib/math/`, `src/ir/self-hosted-ir.ts`). A realm function that
only computes with numbers and booleans can use the same dialect; `js.object.date-utc` is the pilot.

| module | change |
| --- | --- |
| `src/stdlib/library-function.ts`, `src/stdlib/date/calendar.ts` | the shape of such a function, as data without an import of the compiler, and Date.UTC's source |
| `src/backend/wasmgc/resources/native-library-rows.ts` | a realm row from a library function: signature, callees as the row's own helpers, body |
| `src/ir/self-hosted-ir.ts` | the lowering written for Math takes any library function. The realm's owner (`program-consumer.ts`) passes it to the fill, so the backend does not import the frontend. The IR with its providers is cached per process, as the IR itself already was |
| `src/runtime/wasmgc/values/date-calendar-bodies.ts` | the hand-written `buildDateUTC` goes. `buildDateDaysFromCivil` stays for `Date.parse` and the frozen direct compiler (`src/codegen/`) |

Acceptance: the same values as before on every input; a program cannot see or influence the library's source (`name`,
`length`, no constructor, overwritten `Math` and prototypes); no slowdown, no larger program; one lowering for Math and
the realm, no copy.

## Result (2026-12-23, branch `claude/date-calendar-in-js`, measured on main `0ffa32d7`, Node 22.24, 4 cores)

Time per call: the best of 14 interleaved rounds, range over three runs. Bytes: the unoptimized program.

| | before | in JavaScript | V8 |
| --- | ---: | ---: | ---: |
| `Date.UTC` | 129 to 132 ns | 127 to 129 ns | 44 ns |
| `setMonth` | 191 to 221 ns | 191 to 228 ns | |
| program with `Date.UTC` | 38,643 B | 38,607 B | |
| program with `setMonth` | 57,834 B | 57,798 B | |

- A program that only reads date fields has the same bytes as before.
- Compile time: about 80 ms more once per process, in the first compile that uses it; then no measurable difference.
- Values: 2,000,000 random calls equal Node's `Date.UTC`; 1,495,178 calls equal the former algorithm, 45,177 of them with
  a month beyond 2^53, where V8 answers NaN and the specification a number.
- test262: the 280 Date files that use UTC, a setter or a constructor with components have the same verdict before and
  after (279 pass; `setYear/this-time-nan.js` fails in both). Three files hit the 10 s limit in one of the two trees
  while both ran on one box; all three pass in both trees when run alone.

### What the pilot says about the rest of the library

- **Kernels over numbers** can move: same speed and size. The exception is integer division by a constant, which the
  compiler does in f64. All date fields (`js.object.date-component`) in JavaScript were correct, but reading a month took
  136 instead of 111 ns and `setMonth` 265 instead of 190 ns, so they stay by hand until the compiler divides in i32.
- **Generic methods over objects** should wait. Five array methods as ordinary JavaScript in the program, 100 elements,
  against the built-in (one run each, same main; bytes after wasm-opt -O3):

| | built-in | JavaScript | V8 | program, built-in | program, JavaScript |
| --- | ---: | ---: | ---: | ---: | ---: |
| `reduce` | 12.5 µs | 16.7 µs | 0.07 µs | 43.7 KB | 59.4 KB |
| `reverse` | 25.7 µs | 32.8 µs | 0.10 µs | 41.3 KB | 65.4 KB |
| `indexOf` | 4.9 µs | 14.9 µs | 0.09 µs | 49.0 KB | 85.3 KB |
| `join` | 9.0 µs | 17.0 µs | 1.65 µs | 41.8 KB | 54.0 KB |
| `slice` | 26.8 µs | 67.7 µs | 0.10 µs | 50.5 KB | 74.0 KB |

  A property access by a run-time key is expanded in place at every site; it has to become a shared, cheap call first.
  Such methods also need pristine built-ins, which PR 8725 (a realm library analysed as its own program) prepares.

Tests: `tests/issue-8845-date-utc-in-js.test.ts`.
