---
id: 8635
title: "Program image: compile a library once and append a consumer to it, smallest case from end to end"
status: in-progress
created: 2026-12-22
updated: 2026-12-23
priority: high
horizon: l
feasibility: hard
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
parent: 8374
related: [8374, 8584, 8606, 8455, 8509, 8373]
---

# Program image, smallest case from end to end

Step 4 of issue 8374. A library is compiled on its own into an image. A consumer is compiled against the image and only
appends to it. The design (what an image is, keys, facts, refusals) is in the issue file of 8374 and is not repeated here.

## Measured before this step

All numbers are from 2026-12-22 with the prototype compilers of issue 8374, not with this code.

- The complete Temporal library fits into one image: 2.7 MB, 71 s CPU to build.
- 61 of 71 sampled files without `temporalHelpers.js` pass linked, 3.2 s CPU in the median.
- 24 of 32 files with it pass while they compile the helper themselves, 14.9 s CPU in the median. From source it is about 260 s.
- A process with the image runs within the 1,024 MB heap CI allows, also within 768 MB.

## Digests measured, 2026-12-23

Scratch build of 09a4928f98 (PR 8595) with the changes of PRs 8607 and 8627 and issue 8682. Library alone against library +
harness + test in one compile. Both sides were made to select the same runtime, the union of what the library and 24
programs select. No link exists yet: this compares producers and does not test a linker.

- Programs: 21 Temporal files that compile here, every one without a BigInt literal, and three own programs meant to provoke
  differences. A fourth own program and one more file are refused today for other reasons. 1,176 of 4,603 Temporal files
  contain a BigInt literal (text search); this path refuses those, so they are not covered.
- 4,512 keys that are not units of the library's text. Without the common selection 730 differed (one file, 4,280 keys).
- **18 of 21 test files: none differs, none is missing. The other three: two bodies, one cause.**

| Kind | Where | What to do |
|---|---|---|
| The number of a built-in is the index of its metadata type (`native-closures.ts`, `id: type.typeIndex`), so one type more before it moves 305 constants in `builtins:function:initialize` and `match` | 3 test files | A number of the program, so the producer is repaired (issue 8703): count the metadata records. With a loaded prefix the index would be the same anyway. |
| Order of the arms in the dispatchers, 9 bodies, with the same references on both sides | own program with a generator | Foreseen: arms are a record |
| `globalEnumeration`, the global names of a script that a `for-in` or an unknown key can reach, 10 bodies | own script with `for-in` | Data of the program. Foreseen for step 5: the realm reads it, no body contains it. No Temporal file has a `for-in` (text search). |
| The function that creates a text's RegExp literals has a key that lists them all, so library + test has another one than the library (4 keys) | own program with RegExp literals | Nothing. Only the text's own units call it, and each RegExp object holds its pattern itself. Two texts have two such functions, the consumer's is appended. |

Both sides held the library, so this did not test a consumer alone. The third review did, with eight consumers compiled without
the library up to a sealed ledger. In four, only the numbers of the built-ins and the dispatchers differ. In two, about 150
bodies differ; the one cause it looked at are the numbers again. Filling all held bodies costs 2.3 to 3.9 s CPU. To be
repeated with issue 8703 in the base.

What the 24 programs need beyond the library alone, apart from their own units: string constants, types of closure captures and
cells, and the RegExp literals above. They are appended.

## Taken up again 2026-12-24, merged with PR 8393

The project lead decided on 2026-12-24 that the library is wanted. The "stop" below is history. What changed with the merge:

- **`instanceof` works in a program on a library**, for its own classes, the library's classes, errors, `Date` and `Object`.
- **Global names are data.** The program stores its own table of names before the library's start runs, so a script and a library
  may each have top-level names, and a deferred start works.
- **One start module.** `program-startup-adapter.ts` reserves and fills the start functions of a program and of a library.
- **A built-in constructor held as a value can be constructed**: `new C()` in a library reaches `TypeError`, `Date`, `Set` and the
  others (not yet `new C(...list)`, which aborts without a library too). Before, Temporal's `new typeErrorClass(message)` aborted, which stopped 8 of the sampled Temporal files.
- **The realm's repeated self-check is off in a production compile**, as in the neighbouring resource owners
  (`native-builtin-functions.ts`). It ran once per emitted body and grew with the square of the realm.
- **Simplified in the touched code:** the receipt of the emitted bodies is a function of its own in `program-consumer.ts`, the
  second function-frame dump is gone, and `emissionFailed` exists once.

Limits: a `function` declaration of the library is no global of the program (a `var` is). A program on a library skips the last
optimization passes. A new family of built-ins needs a row in `src/ir/program/whole-runtime-objects.ts` or it does not compile.

Checked: 805 ordinary programs have the same bytes as on PR 8393 (f8fa2a2bc8), and the tests of issues 8635 and 8710 pass.

## Go on or stop: measured 2026-12-23, result "stop" for most files

**The work is paused. PRs 8664 and 8706 stay on hold, main is not merged into them, and step 5 of issue 8374 is not started.**
Whether they land or stay as branches is not decided.

Setup: 32 sampled files of `built-ins/Temporal`, a local merge of main 5ad7ac0f98 with PRs 8570, 8664, 8706 and 8601 and a scratch
version of issue 8718. CPU seconds, one run each, two processes at a time, the test runner's self-checks off. `Temporal` came in
by one extra line, because naming it is issue 8373. The stored library: 8.6 MB, about 2 minutes to compile once.

| Files | From source | On the library |
|---|---|---|
| 27 without `temporalHelpers.js`, median / max | 17.2 / 22.6 | 17.5 / 23.8 |
| the same without the listing of byte keys (PR 8716) | 13.9 / 19.4 | 12.6 / 16.8 |
| 2 with the helper, also without that listing | 104 and 124 | 57 and 53 |

- The outcome is the same both ways in all 32 files: 26 pass, 1 stops at run time, 5 are refused at compile time.
- The row with the helper is only a time: its spreads were replaced in a scratch copy so that it compiles, and both files then stop
  at run time, linked and from source.
- **The rule set before:** stop if the median is more than half of the time from source. For files without the helper it is 91 %
  (12.6 of 13.9 s), so this is a stop. They are 3,126 of 4,603. With the helper, linking halves the time.
- Not filling the runtime's functions again (step 5 of issue 8374) would save 4 to 5 s per file. That gives about 8 s, an
  **estimate** from a scratch build that stopped at the seal, and is still more than half.
- Files without the helper are covered from source by issue 8373 (PR 8725).

### Open findings

- **Global names.** The limit is wider than "a script whose global names a function of the realm would have to know". A top-level
  `var`, `let`, `class` or function in the *library* makes every program fail, even `1;`; so does `this.length = …` in one function
  together with `.length` elsewhere. Ordinary programs are refused too: a top-level `var` with `for (var k in {})`, or a class with
  `this.x = x` and a getter together with `var out`. All are refused by name. PR 8688 makes the names data; the program's start
  function then has to store its table before the library's start runs, the comparison has to leave out that global's initial
  value, and with `wholeRuntime` the realm's names always have to be given. No pull request does these three yet.
- **Cost of a program's own code.** 400 small functions are 397 KB and 12 s CPU alone, 2,281 KB and 52 s on the library. 60 functions
  with one `o.k` each are 149 KB, about 2.4 KB per read.
- **Shared functions are written again in the program**, because their key holds a running number of their text. In a small Temporal
  test 60 to 75 % of the program's own code are such copies. They need a key made of the symbol alone; the same holds for
  `__construct:N`.
- **None of the last back-end steps runs on a library or on a program on one** except `widenNonDefaultableTypes`.
- **Options.** What the library lacks for `utf8Storage`, `exceptionKindExport` and `sharedExceptionTag` leaves `compile()` as an
  exception instead of a result with `success: false`. `propertyReadProfiling` is ignored without a word.
- **A fourth checked reader of section numbers is left**, `readU32` in `src/optimize-try-table-shape.ts`.
- **"Cannot access 'expected' before initialization"** stops the compile of 2 of the 32 files, linked and from source. Cause not
  looked at. The other 3 refusals are `super(...args)` (issue 8167).
- **Built-ins that walk an iterable write their loop once per kind of value and kind of iterator.** On the complete runtime that makes
  `Reflect.construct` 575 KB, `Promise.all` and each of its siblings about 170 KB, `new Set(x)` 178 KB. One shared loop would help
  with and without a library.

### Review of both pull requests by Session O, 2026-12-23

Heads 2d520a55bf (8664) and 1abb4d4be6 (8706): no wrong answer found; release after a merge of main and corrections of the text, which
are above. Checked: 221 programs against Node 24 on 6 libraries; 14 programs that replace globals on 12 more; 17 cases of options and
goals; about 45 replaced built-in members in 4 libraries; 400 single-bit flips and 100 cuts of the library file, none accepted; 805
ordinary programs, of which 23 differ from main 650b259bc2, all of them already with 8664, sizes equal, in the five taken apart only
internal numbers of built-ins (issue 8703). Not checked: Temporal, test262, `eval` that creates names on a library, a merge with
today's main.

## Second pull request: what changed against the plan below

The rest of this file is the plan as reviewed. In these places the code differs, and the code is right:

| Plan | Built | Why |
|---|---|---|
| An image format of its own in `src/wasm/image/` | A library is an ordinary, valid module (`src/compiler/program-library.ts`). One custom section `js2.library` has the format's number, a digest of the module and the ledger's prefix. | Any Wasm tool reads and validates it |
| A linker that takes encoded sections of both sides | The program is emitted from the end of the prefix on (`ModuleStart` in `src/emit/binary.ts`), and `src/emit/append-module.ts` joins the two section by section. It reads counts and never an entry. | Fewer parts, no table of references |
| The facts of the image are stored in it | Library and program both state the complete facts (`src/ir/program/whole-runtime-objects.ts`). A new family or fact does not compile before it is there. | Nothing to store, nothing to compare |
| Only modules as programs | Also scripts. One whose global names a function of the realm would have to know is refused by name until issue 8718. | The ledger finds the case by itself |
| Arms by a statement of the image | The complete facts reserve all arities and wrapper signatures up to 15 parameters | Same reason |
| `src/compiler/program-image.ts` | `compilePreparedLibrary` and a third parameter of `runPreparedIrPipelinePresentation` | One path for both |

A program on a library does not install the realm's caller of built-in functions, because the library has done it.

**Not done here:** the program still fills every body of the runtime again, only to compare digests. That is about 5 of the 9 s
CPU of a small linked compile (step 5 of issue 8374). Nearly every test262 file needs issue 8718 first: `sta.js` alone has a
global property that may be created.

### Measured, 2026-12-23

CPU time, one run each, branch before the merge of 917c2d0945, library with a class, a getter, a RegExp and five functions.

| | |
|---|---|
| Library compiled | 81 s, 3.2 GB peak, 3.03 MB |
| Empty program on it | 11.0 s, 0.66 GB peak, reading the library included |
| 13 cases in one program on it | 21.8 s, 2.1 GB peak with a heap of 1 GB |
| Same library compiled twice | same bytes |
| Ordinary test262 files, before and after | 160 files, 0 differences (132 modules, 28 without a module and with the same text) |

The tests are `tests/issue-8635-program-on-compiled-library.test.ts` and `tests/issue-8635-append-module.test.ts`.

### Review of 2026-12-23 by a fresh agent: not ready, 12 findings

| Finding | Answer |
|---|---|
| `instanceof` aborts when linked | Open. The operation cannot call `Function.prototype[Symbol.hasInstance]`, and the complete runtime has it. PR 8588 brings that call. This pull request stays on hold until it is on main, and then gets the case. |
| `Math.max` replaced by the library is ignored by the program | Fixed. A program on a library reads each member of a built-in when it runs, and an unbound name is never proven absent. A library that binds a global of the realm (`Array = f`) is refused by name. |
| A file that is cut off makes the reader run forever | Fixed: one checked reader, `src/emit/wasm-sections.ts` |
| The digest does not cover the prefix | Fixed |
| `emitWat` prints a wrong module | Refused by name |
| Sections that do not join | A library with any other section than the six it can have is refused |
| Section and number readers three times | `provider-manifest.ts` and `bundle-manifest.ts` use the new reader and writer too. The readers in `canonical-recgroup.ts`, `optimize-try-table-shape.ts` and `linker.ts` walk instructions or relocations and stay. |
| FNV-1a three more times | `program-codec.ts`, `async-plan.ts` and `instruction-digest.ts` call the shared one |
| No user in `src` | True until step 6 of issue 8374, which adds the command. Until then the tests are the only user. |
| New files listed as `mixed-needs-split` | Every file in `src/compiler/` has that row today |
| Two predicates in `dynamic-value-legalization.ts` | One |
| The wrong program proves little | One wrong expectation at the end now has to throw |
| Points without a test | Added: a built-in the library replaced, a damaged prefix, a cut-off file, joining, digests. Not added: the library compiled twice gives the same bytes (80 s each time; measured by hand above). |

160 ordinary test262 files after these changes: same bytes or same refusal as before them (280.7 and 278.6 s CPU).

## Implementation Plan

Fourth version, 2026-12-23, after three reviews by fresh agents (not ready, not ready, ready with changes). Their findings are
answered at the end.

**Start condition.** On main, or merged into the branch in this order: PR 8560 (8584, keys from content; on main since
2026-12-22), PR 8536, PR 8570 (8606, record of facts), then PRs 8595, 8607 (on main since 2026-12-23), 8615, 8627, 8643 (work e) and 8644 (issue 8703). This branch holds
only the plan. The places named here are read again on that base before code. Issue 8509 (shared operations) is not a
condition for the first pull request. It is one for the second if the files with `propertyHelper.js` need it, see "Go on or
stop".

### Work before the link, one issue and one PR each

Each is useful to ordinary programs or changes no output, and none leaves an export without a user. State 2026-12-23: a is
issue 8640 (PR 8595), b issue 8646 (PR 8607), c issue 8652 (PR 8615), d issue 8670 (PR 8627), e issue 8682 (PR 8643).

| | Work | Why the link needs it |
|---|---|---|
| a | A regular expression literal is identified by pattern and flags, not by its number in the program | A consumer's literal 0 would be the image's literal 0: a wrong expression without a word |
| b | A dispatcher arm tests the wrapper type of a closure, not its capture struct (`native-invocation.ts`, `allocationTypeIdx: row.shape.type.typeIndex`) | An arm in the image can then serve closures of a consumer. Ordinary programs get fewer arms. |
| c | `new` on a Proxy without a `construct` trap, which aborts where `observesNewTarget` is set. `catches` needs nothing: what it refuses is a named compile error, and test262 files compile with it already. | Both facts are always set in an image |
| d | What the realm holds becomes one input record of `native-realm-requirements.ts`; today it is derived from the uses in the program's IR (`heldFamilies`, `calculate`). Byte-identical. | An image holds more than its text uses, and a consumer's realm is the image's |
| e | What (d) does not cover becomes input too, in one closed record: arities and signatures of the dispatchers, calls of accessors, the reviver call (`native-invocation-requirements.ts`), value resources and RegExp carrier (`planNativeStringValuePhysical`). Derived from the program where nobody states it, as today. Byte-identical. | Library and consumer are planned from the same statement. The issue has to show a user of the record besides the image, or the record lands with the link. |

### The link, this issue

**What an image holds** is given by the generator, never derived from the library or from tests:

- every family, intrinsic and object feature of (d), taken from the closed types that name them, so that a new one does not
  compile until someone decides;
- dispatchers for every arity up to 15, and arms for the reserved wrapper signatures (8374, "Storage and cache");
- the complete list of shared operations of issue 8509, once it exists;
- the record of work e: value resources, calls of accessors, RegExp carrier, extensible object layouts, reviver call. A program
  without an accessor and without an array whose `length` it writes has `unreachable` in the place of accessor calls;
- `costs` of the facts record. Of `held`, not `regexpUnbuiltMatchParts` and `namesSymbol`: there a consumer answers for
  itself, so the two leave `held`.

**Each text has its own namespace.** Two programs share keys today, measured on two scripts named `test.js`: the startup adapter,
the binding of `<module-init>` and the first closure. The consumer's initialization would count as held and never run, without
an error. So:

- The source keys of an image's texts carry the image's name (`sourceKeys` in `src/ir/identity.ts`). Units, bindings, frames and
  closures derive from them. The startup adapter and the f64 leaves take their key from the entry's source identity.
- Functions of the library's text that every program needs are the exception and get fixed keys. That is the shared
  ToPrimitive (`sharedToPrimitive`). The caller of source closures (`builtinCaller`) is installed by the image. A consumer
  neither builds nor installs one.
- The linked start function is the consumer's. It calls the image's initialization, then its own, then drains the jobs once.
  An image's initialization is a function with a fixed key and is not its start function.

**A complete selection has to plan for a consumer that uses nothing.** Two refusals of today stand in the way: `RegExp creation
has no verified literal table` (`native-string-values.ts`) for a text without a RegExp literal, and `JSON reviver requires …`
for a program without any call, because such a program has no invocation resources (issue 8682). Both are repaired in the first
pull request.

**A missing key is a named compile error**, `image lacks <key>`: never an abort at run time, never another result. A closure
of a signature without an arm and a realm part the image lacks are such keys. The sample counts the files that hit it.

**Arms are planned from the image's statement.** An arm is code in a dispatcher and has no key, so a dropped fill would lose a
consumer's arm without an error. Therefore the image states the arm signatures of each arity, library and consumer both plan
their dispatchers from that statement, and the arms are ordered by the key of the signature. The bodies are then equal, and
dispatchers are compared by digest like every other body. They also hold the path for accessors, for built-in callers and for
failures, which a comparison of signatures alone would not see. A signature outside the statement is the error
`image lacks an arm for <signature>`.

**A test262 file with one of these errors fails.** Nothing falls back to compiling the library from source. The sample counts
such files. If more than 1 % hit it, what the image states is wrong, not the file.

**The ledger** (`src/wasm/physical/module-reservations.ts`) opened on an image:

- It starts with the image's records as a prefix: types with their definitions, functions, globals and tags with name, type and
  a mark `held`, without bodies. Positions, handles and type lookups then work unchanged, because they count array entries.
- The cache of `internFunctionType` is seeded from the image's function types.
- Reserving a held key returns the token of the prefix after a comparison of the descriptor. A difference is the error
  `image holds another <key>`. Names are not compared: some contain a number of the program, for example
  `__regexp_prog_0`, and an image has no name section.
- **A held token counts as completed, and a fill of it is dropped.** There are more than 200 fill calls in over 50 files, so
  this is decided in the ledger and not at the producers. Fills still run, so what they return stays as it is. Skipping whole
  packs to save time comes later, by measurement.
- **A dropped body is compared before it is dropped.** The image stores a digest of each body and each initializer as they were
  filled. A difference is the error `image holds another body of <key>`. This finds every fact nobody listed. No body is
  exempt. Measured above.
- The digest is over the body as the ledger holds it, before indices are printed. A reference is written as the key of its
  target, a structural type as its shape. Names of locals and of generated types (`__fn_wrap_3_type`) are left out.
- **Held does not switch off the checks for duplicates.** The ledger notes for each held key whether this consumer has reserved
  and has filled it. A second time fails as it does today.
- `declareFunctionReference` does nothing for a held function: the image's own segment declares it. The check at the seal counts
  the image's list.
- Checks that read bodies must not pass because a held body is empty. They ask one query of the ledger instead:
  `native-builtin-functions.ts` (exception tag), `native-invocation-substrate.ts`, `native-mixed-object-access.ts`,
  `native-primitive-wrapper-storage.ts`, `native-string-create.ts`, `native-realm-object-layouts.ts` (also reads `init`).
- The audits compare the prefix with what was loaded. The partition of `module.functions` in `program-consumer.ts` gets the
  class `held`.

**Who owns a key is stated where it is reserved.** Keys are plain strings, and a consumer's RegExp creator starts like a key of
the realm, so nothing can be read from the text of a key. A reservation says `program` if the resource belongs to one text; the
default is `runtime`. The producers that say `program`: string constants, RegExp literals with their words, matcher and creator
functions, types of closures, cells and generator frames, and the units of the text. A `runtime` key the image lacks is the
error. So a new producer that forgets it gives an error and never a wrong module.

**Two pull requests:**

| | Holds | Shown by |
|---|---|---|
| 1 | Records and digests of a sealed ledger, loading them as a prefix, comparison, ownership of keys, namespace of a text, planned arms, census of held resources, the two refusals above. Everything in memory, no stored format. | Tests that seal a library, load it into a second ledger and compile consumers up to the seal, and one for each refusal |
| 2 | Encoder from a position on, format, linker, path without the finalizer | The acceptance below |

The gate for dead exports looks at `src/codegen` only. The review of pull request 1 checks that each export has a user in `src`.

**Go on or stop.** Pull request 1 cannot run a result, so a fast but wrong prefix would count as success. It gives a time that is
marked "not validated", for the session lead. The decision is made at the end of pull request 2, on results that ran and passed,
on one machine, one process each, reading the image included. Rules in this order:

1. Stop: the median is more than half of the time from source. The time is then spent where an image does not help.
2. Go on: every file under 30 s and the median under 10 s, the two limits of the test runner.
3. Otherwise the session lead decides, with the profile of the slowest file.

Baseline from source, measured by Session H and reported by the session lead on 2026-12-23: without `temporalHelpers.js` 41 to 66 s
CPU, 50 on average; with it 190 to 329 s, 251 on average, at a peak of 5.6 to 12.2 GB. All 4,603 files take about 146 h CPU. It
is measured again next to the linked runs, because the rules need both from one machine.

The sample: the 21 files above and five with `propertyHelper.js`, all lowered with the facts of the image. The prototype needed
209 s for `length.js` with operations written in place and 5.4 s with calls (issue 8374). If one of the five takes more than
30 s, issue 8509 comes first. Consumers are modules in this step, so files that need a script are replaced and named.

Not covered by it: files with `temporalHelpers.js`, 1,477 of 4,603 by text search (425 have `propertyHelper.js`). This path refuses
the helper today, a class inside a function.

**Output:**

- The internal finalizer (`finalizeInternalGcProgram`, called in `src/compiler.ts`) adds and rewrites functions, types and
  globals. It is off for an image and for a consumer, on one explicit path.
- The descriptors in the records are those the ledger sealed, brands included. `widenNonDefaultableTypes` runs later and turns
  `ref` into `ref null`. With widened descriptors a valid key would be refused. Only the bytes of the sections are from after it.
- The encoder writes the entries from the end of the prefix on. The linker puts the image's bytes before them.
- Tables, active elements, memories, data segments and a canonical runtime group of types are refused by name in an image. No
  case of them is known on this path. The declared function references of each side are a segment of their own.
- An image has no name section and no exports. A linked module exports what the consumer exports.

**Consumers in this step are modules.** The global properties of a script (`scriptProperties`, `createdProperties`,
`globalEnumeration`) are data in the realm's bootstrap. A script as consumer is refused by name; step 5 of 8374 lifts it,
before `Temporal` can use an image.

| Module | Change |
|---|---|
| `src/wasm/physical/module-reservations.ts` | The prefix, as above. Loading and comparing it is a file of its own next to it. |
| `src/wasm/image/format.ts` (new) | Sections as bytes, records, start function, and one opaque part for the compiler |
| `src/wasm/image/link.ts` (new) | Appends. Knows sections and counts, no key and no name. |
| `src/emit/binary.ts` | Encoders of section entries take the first entry to write |
| `src/ir/identity.ts` | The namespace of an image's texts |
| `src/compiler.ts` | The one explicit path without the finalizer |
| `src/compiler/program-image.ts` (new) | Text in, image out; image and consumer in, module out. Owns the facts in the opaque part. |
| `src/compiler/ir-program-presentation.ts` | The census joins held resources to the image instead of a receipt |
| `src/ir/prepared-program/program-consumer.ts` | Takes the image. The reservation of the foundation moves out of `materializePhysicalProgram`, so that it does not grow. |
| `scripts/compiler-boundaries.json` | Row for `src/wasm/image`. It does not import `src/emit`, which is not migrated: `program-image.ts` hands it the encoded sections. |

A library's name has no type in the prototype's consumer, and `"" + Temporal.x()` was then refused. The image's top-level
names are therefore declared to the checker with their types, and read from the image's binding by key. Which text declares
them for `Temporal` is decided in issue 8373; here the test library brings its declarations.

### Acceptance

Correctness

- At least 12 consumers give the same result linked and from source with the library in front. None of them writes to a
  built-in: from source that would change the library too. Among them:
  - closures of the consumer called by the library: without captures, with captures the image does not know, returning a
    Boolean and returning a number (one Wasm type, two meanings);
  - an object of a kind the consumer never names, and a realm family the library never uses;
  - a throw across the border in both directions, `instanceof`, a getter of the library;
  - library and consumer with the same file name, and a consumer whose only effect is a throw at the top level;
  - an array's `length` set to an object with `valueOf`;
  - two different regular expressions, each the first of its text, and equal string literals.
- Each consumer has a copy with a wrong expectation, and that copy fails.
- An empty consumer, and one without a RegExp literal and without a call.
- One program for each refusal: missing key, other descriptor and other body under the same key, import the image lacks, unreserved signature,
  script as consumer.
- The entries of the type, function, global, tag and code sections of the image are, byte for byte, the first entries of the
  linked module's.
- Every linked module passes `WebAssembly.validate`. The same input gives the same image bytes.
- Programs without an image are byte-identical.

Quality

- The linker contains no key, no name and no decoding of bodies. No global switch as in the prototype.
- No size grant for the new modules.
- A fresh review agent gets this plan again before code of the link, and the diff before `hold` is released.

### Answers to the review

| Finding | Answer |
|---|---|
| Base has no content keys | Accepted: PR 8560 is part of the base |
| A consumer's closure is not callable from the image | Accepted: work b, reserved arities and signatures |
| `held` and `costs` do not decide what the realm holds | Accepted: work d |
| Bodies cannot be skipped in one place | Accepted: decided in the ledger |
| Contents of the module for held resources undefined | Accepted: prefix records |
| Both forms for regular expressions wrong | Accepted: work a |
| `catches`, `observesNewTarget` | Accepted: work c |
| Script variables in the realm | Accepted: refused here |
| Finalization and census | Accepted: section "Output" |
| Facts stored in a Wasm layer | Accepted: opaque there |
| Section acceptance inexact | Accepted: entries of five sections |
| Not one PR | Accepted: four before this one |
| Missing acceptance criteria | Accepted |

### Answers to the second review, 2026-12-23

| Finding | Answer |
|---|---|
| Keys of the two texts collide, the consumer never runs | Accepted: section on namespaces, two consumers in the acceptance |
| Widened descriptors refuse valid keys | Accepted: descriptors as sealed |
| A dropped fill loses an arm, or any difference of a body | Accepted: record of arms, digests of bodies |
| Functions of the library's initialization have no key | Accepted: fixed key, no second installation |
| The generator's statement has no place in the code | Accepted: work e |
| Base described wrongly | Accepted: start condition |
| Checks that read bodies | Accepted: listed, one query |
| Refusals for other module contents | Accepted |
| `src/emit` is not migrated | Accepted: the linker gets encoded sections |

### Answers to the third review, 2026-12-23

| Finding | Answer |
|---|---|
| "Go" is possible while the design fails, no file of the sample loads a helper | Accepted: five files with `propertyHelper.js`, issue 8509 comes first if they are too slow |
| Exempting the dispatchers leaves a hole | Accepted: planned from the statement, compared like every body |
| The first pull request cannot make the measurement | Accepted: contents of both stated, the decision is at the end of the second |
| "Family of the key" cannot be decided | Accepted: ownership is stated at the reservation |
| A complete selection does not plan for small consumers | Accepted: two repairs, two consumers in the acceptance |
| Declared function references, duplicate checks of held keys | Accepted |
| Go and stop can both be true | Accepted: order of the rules |
| The measurement held the library on both sides | Accepted: stated |
