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
related: [8167, 8341, 8373, 8375, 8527, 8535, 8576, 8592, 8594, 8619, 8663]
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

It holds for functions. Code outside them runs when the library starts, before the program can replace anything.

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

### What holds the rule

| | Sees | Does not see |
| --- | --- | --- |
| **The trace is the guard** (`tests/helpers/built-in-trace.ts`). It runs the library in a realm of its own, in node, and watches every read and write of a property of a built-in, of a public type and of the global object | any use, however it is written: a computed key, an absent field or element, an implicit conversion, a getter of another type | code that its caller does not run, and `in` |
| **The scan is a help** (`tests/helpers/temporal-built-in-scan.ts`). It reads the source with the type checker | names of built-ins, and syntax that calls one (rule 1, 3 and 5), also in code that never runs | absent fields and elements, members of other types, computed keys, values of type `any` |

The caller of the trace is the table of issue 8712: every public function and getter, 524 answers, which the trace compares too. It runs in another realm, so
the trace shows no read of an object of the caller. It may show two lines of the library, the two error classes (see "Limit").

### Acceptance

- The trace shows only these two lines, and the scan finds nothing.
- With the built-ins replaced after the library has started, the program of each type gives the same answers in Node, and one
  program for all types does on the Prepared path.
- The number of test262 files that pass in Node does not change.
- Bytes and compile CPU of the library with PlainTime grow by no more than 10 %. Otherwise the lead decides first.
- No size grant. No operation exists twice.

## Results

On the library of bb465abf06, 2026-12-23:

- The trace shows the two allowed lines and no other. The table runs 98 % of the characters of the library. Before issue 8712
  the caller was a list of 101 arguments for every function, 272,379 calls that ran 92 %; it showed no other built-in either.
  Seven mistakes that were put into the library for a trial all show, for example a field that is left out of a record and a loop
  with `for...of`.
- The scan finds 0 places in the 46 modules that the rule holds for.
- **In Node**, not compiled: the 4,603 files of `built-ins/Temporal` and the 8 of `Date/prototype/toTemporalInstant` pass, before
  and after the change. The programs of nine types give the same answers with 45 built-ins replaced. The program of
  `toTemporalInstant` is not run that way, because it uses `Function.prototype.call` itself.
- **Compiled on the Prepared path:** the program of every type answers as its literal says and no function body aborts, with
  the built-ins as they are. One program that uses all types does so with the 45 built-ins replaced.
- **Every public function and getter compiled**, 2026-12-23 01:49, library of 448008891d on bb465abf06: a trial program calls all
  225 from a table, once before and once after the 45 built-ins are replaced. All 2 × 227 answers equal Node's. A second trial
  shows that each of the 45 replacements takes effect when compiled.
- **After the review**, 2026-12-23 04:20 to 04:37, on the changed library: the same 4,611 files and the programs of all types pass
  in Node. Compiled, the table of issue 8712 with 480 answers equals Node's before and after the replacement; that compiler had
  the source change of PR 8646, which makes the self-checks faster.
- No test262 file was compiled for this issue.

`tests/helpers/temporal-replaced-built-ins.ts` names the 45 built-ins: methods of WeakMap, Array, String, Date, Function, Math,
Reflect and Object, and the iterators of Array and String.

### Limit

A program that replaces the global `RangeError` or `TypeError` gets its own class from the library. `intrinsics.ts` names the two
when it creates an error, because the Prepared path refused `const kept = TypeError; new kept()` (compiler of 7dea763bf9).
[#8663](https://js2wasm.loopdive.com/dashboard/issue.html?slug=8663-constructor-called-through-a-value) allows it since
2026-12-23, so `intrinsics.ts` can take the two at the start like the rest. That change is not made here.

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

The changes after the review add 2,512 bytes to the whole library with a small program (786,455 to 788,967), for
`Array.prototype.filter` at the start. They do not make it slower, 2026-12-23 03:56 to 05:01, load 8 to 13:

| Program | Before | After |
| --- | --- | --- |
| ten calls, compile CPU | 51.0 and 48.2 s | 46.6 and 43.7 s |
| 30,000 times `date.add({ days: 1 })`, compile CPU | 62.8, 56.5 and 53.2 s | 52.6, 53.5 and 60.2 s |
| the same, run time compiled | 15.4, 17.8 and 16.3 s | 15.2, 14.6 and 17.5 s |

An empty object for the constructors in `create.ts`, which each module extends, was tried and dropped: in seven of seven pairs of
the first program the compile took longer, 53.6 s against 49.5 s on average.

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

## Proposal: one compiled program for the library

2026-12-23, for issue 8594 (the test files) and step 4 of issue 8374 (the image). Not decided and not built. The trial was a
throwaway program.

**Which modules.** All 47 of `TEMPORAL_MODULES`, in that order, as one script text without types, imports and exports
(`linkedTemporalLibrary()`). No split by type: the types create each other, and the whole library takes 37 s of compile CPU
where one type takes 19 to 32 s.

**Which exports.** One name, `Temporal`, from `index.ts`. The other top-level names belong to the library only. `index.ts` also
makes the only write to a built-in: it adds `Date.prototype.toTemporalInstant`. For the image this means:

- The list of exported names is `["Temporal"]`. The method on `Date` needs no name.
- The library must start before the program. `intrinsics.ts` takes the built-ins then.
- The text is isolated in the sense of issue 8374: after the start the library reads no built-in that a program can replace. The
  trace of this issue shows it for the code that it runs, 98 % of the library. The exceptions are `RangeError` and `TypeError`, see "Limit".
- Not checked: whether the compiler's question "may this text write a built-in" also sees a write through the kept
  `defineProperty`.

**How the test files reach it.**

| Test | Reaches the library by | Checks | Cost |
| --- | --- | --- | --- |
| program of each type, in Node (as today) | the linked text | 635 answers against literals; those of the nine types also with 45 built-ins replaced | 1 to 3 s per type |
| test262 files, in Node (as today) | the linked text, `temporal-test262.ts` | 4,611 files | 3 to 6 s per type |
| **one compiled program (new)** | the linked text, later the image | no function body aborts; each of the 225 public functions and getters once before and once after the replacement | 91 s CPU and 1.4 GB as a bundle, 376 s and 1.6 GB with the self-checks |

**How it is compiled.** With the compiler as a bundle in a process of its own, like the test262 workers, not with the modules
that vitest loads. The eleven files of today need 2.7 to 3.8 GB each in vitest, and one of them was killed for it in the first
push of this issue (`tests/issue-8579-temporal-own-built-ins.test.ts`, 3.8 GB). The self-checks stay on only if they get faster
(issue 8657); they check the compiler, and this test checks the library.

The compiled program is a table of names and arguments, not calls written out: `["add", ["P1M"], "round", ["hour"]]`. That keeps
its text at 6,163 characters. It makes 227 answers per run. A check in Node counts the public functions and getters that the
table does not reach, so that a new one cannot be forgotten; in the trial it was none.

**What goes away:** the compiled case in the ten files of the types and parts, and the common program of this issue. They cost
2,438 CPU seconds together today.

**What the table does not cover:** errors for wrong arguments (it has eleven errors: the TypeError of `valueOf` for eight types
and three RangeErrors), the order of observable property reads, subclassing, and the text of `toLocaleString`, which it only
compares with Node. test262 covers these in Node; compiled, that is the task of the test262 runs with the image.

**`Temporal.Now`.** `Date.now()` is 0 on the standalone Prepared path on purpose (#8154), so the table compares the clock with
`Date.now()` and expects no time. 26 of the 4,603 files read the clock: 25 in `Temporal/Now` and
`PlainDateTime/prototype/with/calendar-temporal-object-throws.js`. One of them, `Now/instant/return-value-value.js`, calls
`Date.now` itself. With `Date.now` replaced by `() => 0` before the library starts, all 4,603 files pass in Node (2026-12-23).
So the clock at 0 is no gap for test262.

**What is lost:** the 635 answers of the type programs are then checked in Node only. A wrong answer of the compiler for a rare
option can go unnoticed until the test262 files run compiled. When the image exists, a type program is a small consumer of it
and can be compiled again.

**Tried and dropped:** all type programs joined into one program. The compile ran out of memory at 12.8 GB.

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
