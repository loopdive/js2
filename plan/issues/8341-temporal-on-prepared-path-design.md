---
id: 8341
title: "Temporal on the Prepared whole-program path: design decision and implementation plan"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-21
updated: 2026-12-25
priority: high
horizon: xl
feasibility: hard
reasoning_effort: high
task_type: analysis
area: ir, runtime
language_feature: Temporal
goal: ir-full-coverage
depends_on: []
related: [5383, 5407, 4628, 7354, 7842, 8167, 7696]
assignee: "ttraenkler/claude-arch-8341"
---

# Temporal on the Prepared whole-program path

`Temporal` decides 4,611 of the 4,921 ES2026 test262 files. On the Prepared path
(`TEST262_COMPILER_PATH=ir`, target standalone) the name is not in scope: 1 of
154 sampled files passes (Session E's run `probe-ir-results-m1.jsonl`,
2026-12-21, main `f7a235c5be`).

This issue is a design decision and a plan. It contains no product code. Its
children implement it: #8372 (F0), #8373 (F1), #8374 (F2), #8375 (F3) and #8376
(the `@@toStringTag` trap). The type steps get their ids when they start.

It depends on #8329 (classes in a block or function) and #8337 (constructor
spread). Neither has an issue file on main yet, so the frontmatter cannot name
them.

## Decision

**Option B: a self-hosted Temporal library**, our own modules in
`src/stdlib/temporal/`, compiled by the same Prepared front end as user code and
added to a program only when the program reads `Temporal` or
`toTemporalInstant`. It is written from the text of the specification. The first
plan was to port the polyfill where that saves work; that was not done, and
nothing is copied or ported from one. `@js-temporal/polyfill` 0.5.1 ran in Node
as a comparison, and one review of PlainDateTime read a passage of the
proposal's own polyfill to check a result.

Why, in one line each (measurements below):

| | A: polyfill as a program unit | B: self-hosted library | C: hand-written IR |
|---|---|---|---|
| Ceiling | 4,556 / 4,611 (98.8 %) in Node, measured | 4,611 (argument: we own the source; not measured) | 4,611 (argument) |
| Language walls | 15 worked around, then 20 more kinds in 51 functions, measured. Rest parameters, `??`, `?.`, object spread and `super(...)` among them are owed by the path anyway (#8383, #8384) and do not count against A | argument, not measured: the library is written in the subset that compiles. One wall is already measured: two classes that name each other (see "Several modules, one program") | none |
| Needs RegExp, Intl, `class extends Array` | yes, all three, measured | no | no |
| Compile per consumer | 138 s for the whole bundle, measured (bound, loaded box) | same order per line: needs the compile-once step F2 either way | small |
| Size of the work | small source work, large compiler work | about 8,000 lines of TypeScript (estimate) | 60,000 to 100,000 lines of IR builders (estimate) |

What rules A out is not its syntax. It is that the bundle needs a RegExp
engine for its parser (23 literals, 13 constructed), `Intl.DateTimeFormat` at
module top level and jsbi, and that it ends at 98.8 %: the 55 remaining files
can only be closed by patching a third-party bundle. C does not scale (see
"Option C"). B is the only option
that reaches every file, and it is the general mechanism the path lacks for any
large built-in (Intl is next).

**B does not remove the compile-time problem.** The Prepared pipeline needs
about 138 s for a program of the polyfill's size (measured, see "Compile
time"). Whatever the source is, a Temporal program fits the compile limit
(30 s for the first compile, 10 s on a retry: `tests/test262-shared.ts:271`
and `:268`) only when the library is compiled once and reused (step F2). That step is the
largest risk of this plan and has a measured gate.

## Measurements

All runs: 2026-12-21, main `f7a235c5be`, Node v22.23.5, a 4-core box shared with
three other lanes (1-minute load 11 to 20 during the runs). Wall times are
therefore upper bounds; counts are exact. Probes live in `.tmp/` of the lane's
worktree and are not committed; each is described so that it can be rebuilt.

### The corpus (static census of the 4,611 files)

| Directory | Files | a: needs only Temporal | b: BigInt literal in the body | c: `temporalHelpers.js` | d: both |
|---|---|---|---|---|---|
| ZonedDateTime | 901 | 251 | 423 | 49 | 178 |
| PlainDateTime | 773 | 438 | 45 | 276 | 14 |
| PlainDate | 652 | 377 | 45 | 225 | 5 |
| Duration | 540 | 332 | 43 | 146 | 19 |
| PlainYearMonth | 509 | 299 | 28 | 179 | 3 |
| PlainTime | 493 | 261 | 23 | 198 | 11 |
| Instant | 465 | 127 | 222 | 17 | 99 |
| PlainMonthDay | 199 | 129 | 12 | 57 | 1 |
| Now | 66 | 61 | 5 | 0 | 0 |
| `Date.prototype.toTemporalInstant` | 8 | 6 | 2 | 0 | 0 |
| The namespace object | 5 | 5 | 0 | 0 | 0 |
| **Total** | **4,611** | **2,286** | **848** | **1,147** | **330** |

Column a is an upper bound, not a prediction: it is the files whose only
visible dependency is Temporal itself plus `assert.js`, `sta.js`,
`propertyHelper.js`, `compareArray.js` or `isConstructor.js`.

Other counts from the same census: 428 files include `propertyHelper.js`, 348
`compareArray.js`, 124 `isConstructor.js` (with `Reflect.construct`); 490 use
spread or rest in the test body; 13 declare a class in the test body; 8 use
`Proxy`; no file is async and none is a negative test.

### Time zones and calendars

Measured by running all 4,611 files in Node with the polyfill, with
`Intl.DateTimeFormat` wrapped to throw a `RangeError` for every time zone
except `UTC`, `Etc/UTC`, `Etc/GMT`, `GMT` and numeric offsets, and for every
calendar except `iso8601`:

| Configuration | Pass |
|---|---|
| Polyfill, full Intl | 4,556 |
| No IANA rules | 4,556 (no file lost) |
| No IANA rules and no non-ISO calendar arithmetic | 4,556 (no file lost) |

So the edition needs **no tzdata and no non-ISO calendar arithmetic**. 69 files
name an IANA zone, 67 of them as an annotation in a string argument that is
parsed and not resolved. 110 files name a non-ISO calendar, as an identifier
only. None of the 55 files the polyfill fails names an IANA zone. What the
library needs is: `UTC` and fixed offsets, the list of calendar identifiers
(accepted and canonicalised), ISO 8601 arithmetic, and a `RangeError` for
arithmetic in any other calendar. `intl402/Temporal` (2,029 files) is outside
the edition and outside this plan.

### Option A: the polyfill as a program unit

**Conformance ceiling.** All 4,611 files in Node, `@js-temporal/polyfill`
0.5.1, both strict modes, the polyfill installed as `Temporal` and
`Date.prototype.toTemporalInstant` with the built-in descriptor:

| Build | Pass | Share |
|---|---|---|
| ESM bundle with jsbi (what the legacy lane compiles) | 4,556 | 98.8 % |
| UMD bundle (ES5: every method is a constructor) | 4,306 | 93.4 % |

The 55 failures of the ESM build, grouped by file name: property descriptors
and the namespace object (18: the bundle exports a frozen module object whose
properties are enumerable), string and offset validation (13), option reading
order (12), rounding and range (6), others (6). Per directory: Duration 529/540, Instant 460/465, Now 59/66, PlainDate
649/652, PlainDateTime 771/773, PlainMonthDay 197/199, PlainTime 487/493,
PlainYearMonth 497/509, ZonedDateTime 897/901, `toTemporalInstant` 8/8,
namespace 2/5.

**Refusals on the Prepared path.** The path reports one refusal per compile.
Each was worked around in a copy of the published bundle (pretty-printed with
esbuild, jsbi replaced by a stub) to reach the next. In order:

| # | Refusal | Sites |
|---|---|---|
| 1 | `class JSBI extends Array` (#8167: a realm built-in as heritage) | all of jsbi |
| 2 | a class read before its definition may have run (#7842) | 38 classes |
| 3 | `super(...arguments)` (#8167) | 13 |
| 4 | `arguments` in a class member | 15 |
| 5 | `super.method()` (#8167) | 1 |
| 6 | rest parameter in a class member | 1 |
| 7 | top-level `const m = new Map()`: "no typed carrier for native-map" | 1 |
| 8 | rest parameter on a function declaration: "not in Phase 1 IR scope" | 3 |
| 9 | top-level `const x = Date.UTC(…)`: "initializer is dynamic but its global is f64" | 1 |
| 10 | `??` on a dynamic operand | 14, all down-levelled |
| 11 | `?.` on a nullable receiver in top-level code | 14 in the bundle, all down-levelled |
| 12 | property assignment on a class or function value in top-level code | 5 |
| 13 | `__proto__: null` in an object literal | 2 |
| 14 | shorthand property naming a class binding: "identifier is not in scope" | 8 |
| 15 | `new RegExp(pattern)` with a computed pattern (Session C's lane) | 13 |
| 16 | `globalThis[symbol] = function …`: TypeScript's checker throws in `getMembersOfSymbol`, reported as `IrProgramDriverInvariantError` | 3 sites patched together |
| 17 | a method call with a spread argument in a class constructor | 1 |

With these 17 worked around, and every method body moved into a function the
abort-body policy owns (#7354 U), the copy compiles: 1.78 MB, zero imports.
**51 functions then carry an abort body**, in 20 kinds: object spread (13),
"box of a non-primitive value" (5), `Number.isFinite` / `isNaN` / `parseInt` /
`isSafeInteger` / `isInteger` (11), array literal with a spread (4), a dynamic
value assigned to a local typed number or string (9), `padStart` (2), spread
call through a value (2), a closure capture (2), others singly. The binary
traps in its start function. It was not taken further: with jsbi and RegExp
stubbed the run proves nothing about Temporal.

The list is a lower bound: each abort body hides what follows it in the same
function, and the run-time walls (Intl at module top level, a RegExp engine for
the 23 regular expression literals and 13 constructed ones the parser is made of) were not reached.

**Linked or cached form.** Neither exists on this path today, by reading the
code: `refusePreparedArtifactPaths` (`scripts/test262-prepared-request.mjs`)
rejects artifact cache paths; a class "in a program of more than one source"
is refused (`src/ir/classes/prepared-class-refusals.ts:144`);
`tests/test262-shared.ts:220` switches the provider link off for the Prepared
lane. The probe binary has no imports: the path emits one closed module.

### Compile time

| Program | Lines | Result | Wall |
|---|---|---|---|
| One statement | 1 | compiles | 1.2 to 1.7 s |
| `assert.js` + `sta.js` + `compareArray.js` + `propertyHelper.js` + `temporalHelpers.js` (peeled copy) | about 1,700 | refused | 5 to 7 s |
| The polyfill copy, main as it is | 5,371 | refused during lowering | 115 s |
| The polyfill copy, one resolver memoised in a probe build | 5,371 | compiles | 138 s |
| Passing rows of the baseline run (31 rows, any family) | | pass | p50 9.9 s, p90 23.5 s |

Two findings from the CPU profiles (`node --cpu-prof`):

1. **`prepareObjectCreateResolver` rescans the whole program for every unit**
   (`src/frontend/builtins/prepare-object-create.ts`, called from
   `prepareSourceBuiltinResolvers` per lowered unit): 91.2 s of 116.9 s on the
   polyfill copy. It is quadratic in program size and independent of Temporal.
2. With that step memoised, the remaining 138 s are spread over the whole
   pipeline (preparation 47 s, emission 30 s, validation and copies about
   25 s, TypeScript 14 s, garbage collection 26 s). No single fix remains: the
   path costs at least 25 ms per source line at this size, on this box (138 s
   over 5,371 lines; a lower bound, because 51 bodies were aborted instead of
   compiled).

The baseline row shows the same from the other side: a test that passes today
compiles in a median of 9.9 s on this box under load. 14 of the 31 passing
rows took over 10 s, the slowest 28.1 s: these pass only through the 30 s
first-compile limit, and a retry (10 s) would lose them. The path has less
than 2 s of headroom on its slowest passing file before any library is added.

### Option B: what the self-hosting mechanism has and lacks

`src/ir/self-hosted-ir.ts` with `src/stdlib/math` lowers **one typed function
at a time**: `(f64, …) -> f64`, annotated locals, five `Math` members, callees
listed by name, the IR memoised per process. It has no objects, classes,
closures, strings beyond two helpers, or dynamic values. It is the right route
for pure arithmetic and the wrong one for an API surface.

What the test files exercise is the surface: 333 methods and accessors (count
of the polyfill's class members), each with coercions, option reading in a
specified order, brand checks and exact descriptors. That part must be
ordinary dynamic JavaScript, so it goes through the Prepared front end like
user code. A probe proves that this works today:

**Probe: a 45-line `Temporal.PlainTime` (class, `WeakMap` slots, six getters,
`valueOf`, `toJSON`) prepended to 54 real test262 files** (the PlainTime
constructor files, eight accessor and method directories, `Temporal/toStringTag`),
compiled on the Prepared path and run with no imports:

| Verdict | With the `@@toStringTag` line | Without it |
|---|---|---|
| Pass (compile and run) | 31 | 36 |
| Refused: `class MySubclass` in `temporalHelpers.js` (#8329) | 12 | 12 |
| Refused: `new C(...args)` (#8337) | 1 | 1 |
| Trap or throw at run time | 10 | 5 |

In Node the same sources pass 51 of 54 with the line and 50 without (the rest
are the probe's omissions: no `from`, no fractional seconds in `toJSON`, and
without the line no `@@toStringTag`). So `name`, `length`, property
descriptors, "not a constructor", brand checks and "throws without `new`" come
out right from a plain class with no special support.

Two gaps of the path showed up, both needed by the library itself:

- **`Object.defineProperty(C.prototype, Symbol.toStringTag, …)` makes every
  later `new C()` trap** (found by bisection; it is the difference between the
  two columns).
- Of the 5 remaining failures, 3 are the probe's omissions. The other 2 pass in
  Node and fail on the path: `PlainTime/get-prototype-from-constructor-throws.js`
  (trap) and `Temporal/toStringTag/string.js` (`String(Temporal)` with a
  `@@toStringTag` on a plain object). Not diagnosed further.

What the mechanism lacks, item by item:

| Need | State on the path | Plan |
|---|---|---|
| A global that names library code | `Temporal` is "not in scope"; the catalog has no row | F1 |
| Classes with internal slots | Private names are refused; a module-level `WeakMap` works (probe) | `WeakMap` slots now; private names when the path has them |
| Exact descriptors, names, lengths | Right for class members (probe: 31 files) | none |
| A data property on a class prototype (`@@toStringTag`) | `defineProperty` on the prototype breaks construction (probe) | #8376, before F3 |
| `@@toStringTag` read by `Object.prototype.toString` on an ordinary object | fails (probe: `toStringTag/string.js`) | fix in the built-ins lane before F1 is done |
| `Reflect.construct` with a `newTarget` whose `prototype` getter throws | traps (probe) | with #8337's followers |
| Brand checks | Work (probe: `branding.js` files pass) | none |
| Subclassing (`class X extends Temporal.PlainDate`) | Needs block classes (#8329); ordinary heritage otherwise | #8329 |
| BigInt for epoch nanoseconds | Literal and arithmetic are refused (Session C) | The library keeps nanoseconds as two numbers; BigInt only at the four API points that take or return one |
| Option reading order | Follows from writing the steps in specification order | review criterion |
| ISO string parsing | The polyfill uses 36 regular expressions | a hand-written parser, no RegExp |
| Compile once | Nothing | F2 |

### Option C: hand-written IR algorithms

The existing built-ins are `IrInstr` arrays written by hand
(`src/ir/program/`, 33,256 lines for every built-in the path has).
`dateCalendarTime` in `dynamic-date.ts` takes 30 lines to coerce the seven
arguments of `Date.UTC`. Temporal is 11,478 lines of TypeScript in the polyfill
(8,000 without Intl, non-ISO calendars and jsbi glue, estimate); at the
observed ratio of 8 to 12 IR lines per source line that is 60,000 to 100,000
lines of builders, two to three times everything `src/ir/program/` holds. The
order-of-operations tests (property reads, getters, `valueOf` calls in an exact
sequence) would each be encoded by hand. It breaks the size and duplication
rules of the IR quality policy and has no reviewer who could check it against
the specification. Rejected.

### What Temporal files need besides Temporal

| Need | Files | Evidence | Owner |
|---|---|---|---|
| Classes in a block or function (#8329) | 1,477 (every file that includes `temporalHelpers.js`) | census; 34 of 154 sampled rows; the harness declares `class MySubclass` inside 5 methods | Session E, lane 1 |
| BigInt literals and arithmetic | 1,178 in the test body, 7 sites in `temporalHelpers.js` | census (the earlier count of 752 missed literals with numeric separators); 6 of 154 sampled rows | Session C |
| `new C(...args)` (#8337) | every `checkSubclassing*` helper, 490 files use spread or rest | peeled harness copy | #8337 |
| `??` on a dynamic operand | `temporalHelpers.js` line 385, behind #8329 in all 15 of 39 probed rows | behind-run with a stub `Temporal` | IR front end, no owner yet |
| Rest parameter on an object-literal method | `checkSubclassingIgnored`, `checkSubclassingIgnoredStatic` | peeled harness copy | IR front end, no owner yet |
| Spread call through a value (`instance[method](...args)`) | 12 sites in the harness | peeled harness copy | with #8337 |
| "box of a non-primitive value" | harness, not located further | peeled harness copy: the list stops here and is not complete | IR front end, no owner yet |
| `JSON.stringify` (`dyn.json_stringify`) | abort body in `assert.js`, reached only when an assertion fails | 16 of 21 compiled rows | built-ins lane |

**"Cannot access 'expected' before initialization"** is not a refusal. It is a
false warning of the early-error pass. `collectTDZRefs`
(`src/compiler/early-errors/tdz.ts:138`) stops at function declarations,
function expressions, arrows and classes, but not at a **method of an object
literal**. `temporalHelpers.js` is one `var TemporalHelpers = { … }` statement
whose methods have parameters named `expected`, `duration`, `datetime`, `date`
and `args`; a test that later declares `const expected` gets one warning per
use in the harness. The severity is `warning`, the compile continues, and the
real refusal of all 20 such rows in the sample is #8329 (the same row's error
text ends with it). Fix: add `ts.isMethodDeclaration`, accessors and
constructors to the stop list. Owner: whoever owns `src/compiler/early-errors/`
(shared front end, outside the IR lanes). It turns no file green; it removes
noise from 20 of 154 error strings.

## Implementation Plan

### Target structure

```
src/stdlib/temporal/            the library: ordinary TypeScript, no compiler imports
  index.ts                      the namespace object: nine properties, @@toStringTag
  slots.ts                      brand and internal slots (one WeakMap per type)
  abstract-ops.ts               ToIntegerWithTruncation, ToPositiveInteger, IsPartialTemporalObject, …
  options.ts                    GetOptionsObject, GetOption and the named options, in specification order
  iso-calendar.ts               ISO date arithmetic: days in month, balancing, week of year, differences
  time-duration.ts              time durations as (seconds, subsecond nanoseconds): add, compare, divide, round
  rounding.ts                   RoundNumberToIncrement and the nine rounding modes
  iso-parse.ts                  hand-written ISO 8601 / RFC 9557 parser (no RegExp)
  iso-format.ts                 the ToString family
  time-zone.ts                  UTC and fixed offsets: identifiers, offset strings, epoch ↔ wall time
  calendar-id.ts                the calendar identifier list, canonicalisation, the non-ISO RangeError
  epoch.ts                      epoch nanoseconds as two numbers; the BigInt boundary (4 functions)
  duration.ts  instant.ts  plain-time.ts  plain-date.ts  plain-date-time.ts
  plain-year-month.ts  plain-month-day.ts  zoned-date-time.ts  now.ts
  legacy-date.ts                Date.prototype.toTemporalInstant
src/ir/realm-library/           the mechanism: pure, backend-independent
  registry.ts                   global name or realm member → library entry module
  demand.ts                     which libraries a program reads (identifier read, global-object escape)
  image.ts                      F2: the compile-once form of a library
src/runtime/contracts/native-realm-catalog.ts
                                one row: the global `Temporal`; `toTemporalInstant` already has its row
```

One type per module, one concern per shared module, no module over the size
budget. A type module exports its class and its `create…` and `to…` functions;
a cross-type method (`PlainDate.prototype.toZonedDateTime`) lives in the
receiver's module and calls the other module's `create…`.

**Reuse.** The library mechanism replaces nothing in the frozen legacy lane
(`src/temporal-provider.ts`, `src/codegen/temporal/`, `src/temporal-intl-shim.ts`
stay until that lane is retired). It reuses: the Prepared front end unchanged
(a library is source units), the abort-body policy as the library's own lint,
the catalog's row shapes, and the process cache pattern of
`self-hosted-ir.ts`. `src/stdlib/math` stays as it is.

**Pure arithmetic on the typed route from the start.** The functions of
`iso-calendar.ts`, `rounding.ts` and `time-duration.ts` that take and return
numbers only (days from civil date, day of week, leap year, days in month,
the rounding modes on a number) are written as typed f64 functions and go
through `self-hosted-ir.ts`, compiled once per process. The Prepared path
already calls such functions: `src/ir/prepared-program/program-f64-leaves.ts`
plans "pure f64 leaf callables" for `src/stdlib/math`. A function that returns
a record (`balanceISODate` → year, month, day) cannot take this route, which
carries f64 only; it is split into number-valued leaves or stays a dynamic
unit. Not measured: how many of the operations qualify. F3 records the count.

**What a program pays.** A program that never reads `Temporal` pays nothing.
A program that reads it pays for the whole library except `now.ts` and
`legacy-date.ts`: every type converts to every other type through its
prototype methods, and a prototype's methods are reachable through a computed
key (`instance[method]` in `temporalHelpers.js`), so dropping an unread method
is unsound without a closed-world proof. "Pay per type" is therefore not a
goal of this plan; "pay once" (F2) is.

### Steps

File counts are upper bounds from the census table above, not predictions:
column a for a type when its step lands alone, the full row when #8329, #8337
and BigInt have landed. Nothing turns green before F1 and F2. Order: F0, the
F2 spike, F1, then F3 with T1.

| Step | Content | Files it can turn green | How measured |
|---|---|---|---|
| F0 (#8372) | Compile-time foundation: make `prepareObjectCreateResolver` one scan per program; re-profile the polyfill copy; record ms per line | 0 | profile: 91.2 s of 116.9 s |
| F1 (#8373) | Library mechanism: registry, demand, the catalog row, `index.ts` with nine stub classes, and the link of the modules into one program (see "Several modules, one program") | 5 (namespace) | census |
| F2 (#8374) | Compile-once image, with the gate below. **Comes before F1's catalog work** | 0 by itself; without it none of the following fits the limit | compile-time table |
| F3 (#8375) + T1 | Shared modules (slots, abstract-ops, options, iso-calendar, time-duration, rounding, iso-parse, iso-format, time-zone, calendar-id, epoch) built **together with PlainTime by one agent**, so no shared function exists without a consumer. Needs the `@@toStringTag` fix | 261, then 493 | census |
| T2 | Duration (without `relativeTo`) | about 300, then about 480 | census; the `relativeTo` share is an estimate |
| T3 | PlainDate | 377, then 652 | census |
| T4 | PlainYearMonth, PlainMonthDay | 428, then 708 | census |
| T5 | PlainDateTime | 438, then 773 | census |
| T6 | Instant | 127, then 465 | census |
| T7 | ZonedDateTime, Duration with `relativeTo` | 251, then about 960 | census |
| T8 | Now, `toTemporalInstant` | 67, then 74 | census |
| Close | The 55 files the polyfill fails, by family | part of the rows above | Node run |

**The F2 gate.** F2 starts as a spike with a throwaway library of the
polyfill's size (the probe copy serves). It passes when, on the CI runner and
on 60 files, all four hold:

1. **Time.** A program that reads `Temporal` compiles in at most 2 s more than
   the same program with the read removed, and the library adds at most
   100 ms to instantiation.
2. **Same verdicts as source.** The 54 PlainTime files of the mini probe give
   the same verdict, file by file, with the library taken from the image as
   with its source prepended to the test.
3. **A consumer that adds kinds.** A program that holds a Proxy and a BigInt
   and passes both into the library (`Temporal.PlainTime.from(proxy)`,
   `new Temporal.Instant(1n)`) gives the same answers from the image as from
   prepended source.
4. **The image runs.** The spike library reaches the end of its start function
   in a consumer. The polyfill copy does not qualify for this: it traps at
   start. Use the mini PlainTime library, padded to the polyfill's size only
   for condition 1.

Conditions 2 and 3 exist because the legalisation of dynamic values is
closed-world: each kind chain is cut to the kinds and families the consumer
admits (`b.kinds.kindsOf`, `ProgramObjects`, `holdsFamily`). A sealed unit is
therefore either legalised for every kind, whose size and speed are not
measured, or wrong for a consumer that adds a kind. The spike reports which of
the two it chose and what the all-kinds form costs in bytes and compile time
against the consumer-cut form.

Candidates, in the order to try:

1. **A sealed library image per compiler process**: the library's units are
   lowered, legalised and validated once, kept as identity-free templates (the
   pattern of `irCache` in `self-hosted-ir.ts`), and spliced into each program;
   the program-wide passes skip sealed units. The profile says lowering and
   TypeScript are 36 s of 138 s, so this alone is not enough: the image must
   also carry the encoded function bodies with symbolic references.
2. **A separately compiled library module merged at the Wasm level.** This
   needs a fixed ABI between the realm runtime and a library, which the path
   does not have: the runtime is generated per program.

If neither meets the gate, the lead decides between a higher per-file limit
for the whole lane (a CI policy change, not a special case for Temporal) and
stopping. The T steps do not start before the gate is passed.

**Several modules, one program.** The modules of `src/stdlib/temporal/` cannot
join a consumer as separate sources today: a class in a program of more than
one source is refused (`src/ir/classes/prepared-class-refusals.ts:144`). The
mini probe passed only because its one file was prepended to the test. F1
therefore delivers a link step in `registry.ts`: the modules are joined in a
fixed order into one source text with the imports and exports removed, and
that text is one unit of the consumer's own source. This is the form the image
of F2 is built from.

The types also name each other in a cycle (PlainDate ↔ PlainDateTime ↔
ZonedDateTime). Measured 2026-12-21 at `af02a472fc`, one source, Prepared path:

| Form | Result |
|---|---|
| Two classes, each `new`s the other in a method | refused: "class B is read before its definition may have run (… its TDZ: #7842)" |
| The same through hoisted `createA` / `createB` functions | refused, same reason |
| Each class stored in a `const types = {}` after its definition, methods read `types.B` | compiles, answers right |
| Acyclic order (the class read is defined first) | compiles, answers right |

So the link order is the dependency order where there is one, and a cross-type
reference against the order goes through one `types` record in `slots.ts`,
filled by each module after its class. F1's acceptance test has two stub
classes that create each other this way. If #7842 lifts the refusal first, the
record is not introduced.

**Parallel work.** After F1, F2 and F3 with T1: one agent per further T step, each owning its
type module and that module's tests. T2 to T4 have no dependency on each other.
T5 needs T1 and T3; T6 needs nothing but F3; T7 needs T5 and T6; T8 needs T6
and T7. A cross-type method is written by the receiver's agent and calls the
other type's `create…`; until that type lands, its module exports the stub
class from F1, so every module compiles from the first day. Shared modules have
one owner (the F3 and T1 agent) for the whole effort: a type agent that needs a new
shared function asks for it instead of adding a private copy.

### Correctness criteria

- A type step is done when every file of its directory passes on the Prepared
  path, measured with the lane's `run.sh` settings, or each remaining file is
  listed with what blocks it: a foreign issue (#8329, #8337, BigInt) or "a
  sibling type's stub", naming the T step that removes it.
- No test is changed, skipped or special-cased; the compiler never detects
  test262.
- No regression in the completed edition (ES5) and no change in JS-host output.
- A program that does not read `Temporal` compiles to the same bytes with and
  without the library present (a byte-identity test in F1).
- The library compiles with **zero abort bodies** on the Prepared path
  (a test asserts `requiredPreparedAbortBodies(result).length === 0`). A
  construct the path refuses is not used, or its support lands first.
- The four BigInt entry points (`new Temporal.Instant`,
  `fromEpochNanoseconds`, `epochNanoseconds`, `new Temporal.ZonedDateTime`) are
  the only BigInt code in the library.

### Code-quality criteria

- `src/stdlib/temporal/` imports nothing from the compiler; `src/ir/realm-library/`
  knows no library by name except through `registry.ts`.
- One abstract operation, one function, named after its specification name
  (`ToTemporalDate` → `toTemporalDate`), with the specification's step order
  kept. An operation used by two types lives in a shared module.
- No file over the LOC budget and no function over the function budget,
  without grants: a type that does not fit is split by concern (construction,
  arithmetic, conversion, formatting).
- No code is copied or ported from a polyfill. Each child issue names the
  differences that the comparison with `@js-temporal/polyfill` 0.5.1 showed.
- Each child PR passes the adversarial review of the IR quality rule before
  its hold is released.

### Compile-time budget

| | Budget | Today |
|---|---|---|
| Added compile time for a program that reads `Temporal` | 2 s on the CI runner (target) | 138 s for a library of this size, measured on a loaded box |
| Added instantiation time | 100 ms (target) | not known. The probe binary (1.78 MB) traps in its start function: Wasm compile 7 to 25 ms and 2 to 47 ms to the trap, five runs, 2026-12-21, load 8. That is the time to a trap, not an instantiation |
| Run time over the edition | no target yet | estimate: at 20 to 70 ms of Wasm compile and start per file (the row above, a lower bound), 4,611 files cost 1.5 to 5.5 minutes of worker time and 6.9 GB of Wasm to emit and compile per run. F2 measures it on its 60 files |
| Added binary size | 1.5 MB (estimate from the probe's 1.78 MB with jsbi stubbed and Intl included) | |
| A program that does not read `Temporal` | 0 | 0 |

The two targets are not measurements. They become measurements at the F2 gate.

### Risks

1. **Compile once (F2) may not be reachable on a path that emits one closed
   module and legalises closed-world.** Then no source-level Temporal fits the
   limit, under any option.
2. **The path's own throughput.** The limit is 30 s for a first compile and
   10 s on a retry. A passing test compiles in a median of 9.9 s on this box
   today and the slowest in 28.1 s, so the 2 s the library may add is all the
   headroom there is. F0 removes one quadratic step; the profile shows no
   second single cause.
3. **Foreign dependencies gate 2,325 of the 4,611 files** (#8329 and its
   followers in `temporalHelpers.js`: 1,477; BigInt: another 848). The harness
   list above is not complete: peeling stopped at "box of a non-primitive
   value".

### Test files to verify

- The probe's 54 files, as the first acceptance set of T1:
  `test/built-ins/Temporal/PlainTime/*.js`,
  `PlainTime/prototype/{hour,minute,second,millisecond,microsecond,nanosecond,valueOf,toJSON,toStringTag}/*.js`,
  `Temporal/toStringTag/*.js`.
- F1: `test/built-ins/Temporal/{keys,getOwnPropertyNames,prop-desc}.js`,
  `Temporal/toStringTag/*.js`.
- The `@@toStringTag` gap (#8376), as a test in the class lane:
  `class C {}; Object.defineProperty(C.prototype, Symbol.toStringTag, { value: "T", configurable: true }); new C();`
  traps today.

## How the measurements can be repeated

- Node conformance: for each file, a fresh `vm` context; evaluate the linked
  bundle (`tests/dogfood/fixtures/*.tgz`, linked as
  `tests/dogfood/setup-temporal-polyfill.mjs` does) with the export statement
  replaced by an assignment; define `Temporal` and `toTemporalInstant` with
  `{ writable, configurable }`; evaluate `assert.js`, `sta.js`, the includes and
  the test, sloppy and strict. The zone and calendar runs wrap
  `Intl.DateTimeFormat` before the bundle is evaluated.
- Prepared compiles: `compile(source, { target: "standalone", wholeProgram: {
  kind: "prepared-program-required", version: 1 }, allowJs: true,
  skipSemanticDiagnostics: true, scriptGoal: true })` from
  `scripts/compiler-bundle.mjs`, abort bodies from
  `requiredPreparedAbortBodies(result)`.
- The 138 s row used a copy of the built bundle in which
  `prepareObjectCreateResolver` computes its whole-program answer once. It is a
  measuring device, not a fix: it also skips the resolver's staleness check.

## Review

Reviewed by lane-base64 on 2026-12-21. Verdict: **option B approved with
changes**. All seven points are taken into the text above; none is rebutted.

| Point | Change |
|---|---|
| 1. The F2 gate tested time, not soundness | Gate conditions 2 to 4 and the closed-world paragraph |
| 2. Several modules in one program | "Several modules, one program", with a measurement of the class cycle; part of F1 |
| 3. The limit is 30 s, 10 s on a retry | Decision, compile-time section and risk 2 corrected; 14 of 31 passing rows over 10 s, slowest 28.1 s (m1 run) |
| 4. Pure arithmetic on the typed route | Adopted for number-valued functions; records cannot take it |
| 5. What rules out option A | RegExp, Intl, jsbi and the 55 files, not the syntax the path owes anyway |
| 6. F3 without a consumer | F3 is built with T1 by one agent |
| 7. Estimates marked | B's ceiling, "no walls", 25 ms per line, instantiation; done criterion and run-time cost added |

Order after the review: F0 (#8372), the F2 spike (#8374), F1 (#8373), F3 with T1.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with PR 8647 (`4cd3ae688d`, 2026-12-23); 2 of the 2 test262 files it names pass in the standalone baseline of 2026-12-25.
