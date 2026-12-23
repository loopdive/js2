---
id: 8579
title: "Temporal library: the library does not call built-ins that the program can replace"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: bug
area: runtime
language_feature: Temporal
goal: ir-full-coverage
parent: 8341
related: [8167, 8341, 8373, 8375, 8527, 8535, 8576, 8592, 8594, 8619]
depends_on: [8576, 8594]
assignee: "ttraenkler/temporal-lib-2"
---

# Temporal library: the library does not call built-ins that the program can replace

The library is ordinary TypeScript in the realm of the program, so `plainTimeSlots.get(this)` calls whatever the program has
put on `WeakMap.prototype`. After `WeakMap.prototype.get = function () {}`, `new Temporal.PlainTime(6).hour` throws. The
specification has no such call: the types keep their data in internal slots.

A second way to the same mistake is a missing property. The library read an absent field of its own record from
`Object.prototype`. After `Object.prototype.month = 7`, `Temporal.PlainDate.from(bag)` threw "month and monthCode differ" for
a bag without a prototype that holds year 2020, monthCode "M02" and day 1. The right answer is 2020-02-01.

## Implementation Plan

### Measurement

By the type checker, over the library with all types and `Temporal.Now` (8c0ccaf234), 2026-12-22: 259 places depend on
something that a program can replace.

| What | Places |
| --- | --- |
| `TypeError` and `RangeError` | 108 |
| methods of WeakMap, and the constructor | 50 |
| methods of String | 37 |
| `indexOf` of a list or a text | 8 |
| other methods of Array | 10 |
| other functions, constructors and symbols | 39 |
| syntax that calls the array iterator, fields that may be missing, writes to elements that may be missing | 7 |

`Date.prototype.toTemporalInstant` (#8619) adds one more: it reads `Date.prototype.getTime` when it is called.

### The rule

1. **Only `intrinsics.ts` names a built-in.** It is the first module and takes each of them once, when the library starts.
   Methods are called with `Reflect.apply`, which is taken too. ToPrimitive calls the program's own `valueOf` the same way.
2. **Where syntax does the work, no built-in is taken**: a counting loop, `text[i]` inside the length, `c >= "0"`, `+digits`,
   a template literal.
3. **No syntax that calls a method behind the scenes**: `for...of`, `for...in`, spread, array patterns, `instanceof`, regular
   expressions, `await` and `yield`.
4. **A record has all its fields**, an absent one as undefined. No optional fields.
5. **Errors** come from `rangeError(…)` and `typeError(…)` of `intrinsics.ts`.
6. **Only existing elements and fields are assigned.** An assignment to a missing one runs a setter of the prototype. So a
   record or a list is made complete by a literal, and a list whose elements are assigned has a type of fixed length.
7. **No type uses a public method or getter of another**, which the program can replace as well.

### Target structure

| Module | Concern |
| --- | --- |
| `intrinsics.ts` (new) | the built-ins, taken at the start |
| `lists.ts` (new) | the first position of a value in a list or a text |
| `ascii.ts` (new) | digits, letters and lower case; `text-cursor.ts` and `iso-annotations.ts` had these as character codes |
| `calendar-fields.ts` | one function creates a complete record of fields |
| `mathematical.ts` | gets `min` and `max` |

`tests/helpers/temporal-built-in-scan.ts` checks the rule for every module, also for types that come later.

### Acceptance

- The scan finds nothing.
- With the built-ins replaced after the library has started, the program of each type gives the same answers in Node, and one
  program for all types does on the Prepared path.
- The number of test262 files that pass in Node does not change.
- Bytes and compile CPU of the library with PlainTime grow by no more than 10 %. Otherwise the lead decides first.
- No size grant. No operation exists twice.

## Results

On the library of bb465abf06, 2026-12-23:

- The scan finds 0 places in the 46 modules that the rule holds for.
- **In Node**, not compiled: the 4,603 files of `built-ins/Temporal` and the 8 of `Date/prototype/toTemporalInstant` pass, before
  and after the change. The programs of nine types give the same answers with 45 built-ins replaced. The program of
  `toTemporalInstant` is not run that way, because it uses `Function.prototype.call` itself.
- **Compiled on the Prepared path:** the program of every type answers as its literal says and no function body aborts, with
  the built-ins as they are. One program that uses all types does so with the 45 built-ins replaced.
- No test262 file was compiled for this issue.

`tests/helpers/temporal-replaced-built-ins.ts` names the 45 built-ins: methods of WeakMap, Array, String, Date, Function, Math,
Reflect and Object, and the iterators of Array and String.

### Cost

Measured on 2026-12-22 with the compiler of 7dea763bf9, on two trees that differ only in this issue. Each row is the text of
the modules that the type reaches, without a program that uses it. The times are CPU seconds on a loaded machine, one run
unless two are given. The last row is a run of 2026-12-23 on bb465abf06 and on this issue; the others ran on 8c0ccaf234 with the
same library text.

| Modules of | Bytes before | after | | Compile CPU before, s | after, s |
| --- | --- | --- | --- | --- | --- |
| PlainTime and Duration | 614,278 | 644,291 | +4.9 % | 33.5 / 30.5 | 31.9 / 29.7 |
| Instant | 496,633 | 559,707 | +12.7 % | 17.3 | 18.9 |
| Duration | 597,434 | 634,848 | +6.3 % | 27.0 | 26.8 |
| PlainDate | 583,339 | 620,397 | +6.4 % | 23.9 | 26.5 |
| PlainDateTime | 591,440 | 627,480 | +6.1 % | 27.8 | 26.0 |
| PlainYearMonth | 577,411 | 618,786 | +7.2 % | 24.7 | 25.6 |
| PlainMonthDay | 485,142 | 553,668 | +14.1 % | 18.5 | 18.5 |
| ZonedDateTime | 605,142 | 637,246 | +5.3 % | 28.6 | 29.4 |
| the whole library | 859,494 | 726,791 | −15.4 % | 43.8 | 37.3 |

The library with PlainTime stays below the limit of 10 %. Instant and PlainMonthDay grow by about 65,000 bytes, a fixed part of
the runtime that a call of a native function as a value needs: a small program with `"abc".slice(1, 2)` has 51,275 bytes, and
89,597 with `Reflect.apply`. The larger types grow by 30,000 to 41,000 bytes.

### Cost of the compiled test files

Eleven test files compile the whole library, each with a program of its own. Measured on 2026-12-22 from 23:07 to 23:59, one
file after another, on 4 cores with a load of 6 to 11 from other work. The machine was never quiet, so CPU seconds are given.

| Test file | CPU s | Clock s |
| --- | --- | --- |
| 8375 PlainTime | 373 | 379 |
| 8504 Instant | 187 | 235 |
| 8516 Duration | 188 | 222 |
| 8520 PlainDate | 207 | 234 |
| 8527 ZonedDateTime | 215 | 245 |
| 8535 PlainYearMonth | 244 | 246 |
| 8576 Now | 183 | 214 |
| 8579 all types, built-ins replaced | 212 | 243 |
| 8592 PlainMonthDay | 224 | 263 |
| 8594 PlainDateTime | 237 | 253 |
| 8619 toTemporalInstant | 168 | 186 |
| **together** | **2,438** | **2,721** |

The ten files that run test262 in Node take 3 to 6 s each.

**Most of that time is not the compile.** The program of PlainTime, 2026-12-22 and 23, one run each, CPU seconds for the bundle
and clock seconds of the test for vitest:

| How it is compiled | Seconds |
| --- | --- |
| bundled compiler, as the test262 workers do | 54 |
| the same with a heap of 1,024 MB | 60 |
| the same with the self-checks of the Prepared path (`JS2WASM_VALIDATE_PREPARED=1`) | 473 |
| vitest without the self-checks | 110 |
| vitest as it is, with the self-checks | 325 to 334 |

A larger heap for vitest changes nothing (2,048 and 4,096 MB: 333 and 325 s). `vitest.config.ts` turns the self-checks on, and
the test262 workers turn them off.

## Built-ins that the Prepared path lacks

Found on 2026-12-22 with the compiler of 7dea763bf9. The smallest program for each:

1. **The functions of `Number` cannot be replaced.** The compiler refuses the assignment, and also `Object.defineProperty`, with
   "dynamic operation Number.isInteger is not reachable on this path yet (#7350 B3bc)":

   ```js
   Number.isInteger = function () { return false; };
   if (Number.isInteger(1)) throw new Error("not replaced");
   ```

2. **An assignment to a function of `Object` traps** at run time in `js.object.set` ("unreachable … builtins:unmodelled:%Object%").
   `Object.defineProperty(Object, "create", { value: … })` works:

   ```js
   Object.create = function () { return 1; };
   if (Object.create(null) !== 1) throw new Error("not replaced");
   ```

3. **A character of a template literal, read with a literal index**, gives the function an abort body ("element access on string
   with index FirstLiteralToken not in slice 12"). The same read of a parameter works:

   ```js
   function isNegative(value) { const text = `${value}`; return text[0] === "-"; }
   if (!isNegative(-12)) throw new Error("wrong");
   ```

The library uses none of these forms. The test replaces the functions of `Object` with `Object.defineProperty`, and leaves out those of
`Number`, which the scan finds.
