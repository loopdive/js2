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

## Linked against the real library

2026-12-22, 15:08 to 15:10Z, load about 8. Library: `linked-bcca5c4d89` of #8375 (1,188 lines, checked against Node by its
author). Image with one function per built-in (#8455) and one per dynamic operation (#8509): 1,697,584 bytes, 2,128
functions, 95 of them shared operations, 54 s CPU to build.

| File | Verdict | Compile, link and encode, CPU | Start |
|---|---|---:|---:|
| `PlainTime/length.js` | passes | 5.7 s | 115 ms |
| `PlainTime/name.js` | passes | 6.4 s | 85 ms |
| `PlainTime/prop-desc.js` | passes | 6.1 s | 85 ms |
| `PlainTime/compare/length.js` | passes | 6.2 s | 115 ms |
| `PlainTime/builtin.js` | passes | 4.8 s | 86 ms |
| `PlainTime/constructor.js` | passes | 4.8 s | 149 ms |
| `PlainTime/prototype/hour/basic.js` | passes | 4.9 s | 167 ms |
| `length.js` with the expected value changed | throws | 6.9 s | 256 ms |
| `name.js` with the expected value changed | throws | 6.1 s | 284 ms |

- Each passing file was run again with a trap at the end of its code, and the trap was reached.
- Reading the stored image adds 0.4 to 0.7 s per process.
- The same `length.js` with the library in front of it, 14:34 to 14:38Z: 23.6, 27.3 and 27.8 s compile CPU, 751,169 bytes, start 93 to
  118 ms.
- Peak memory while running: 64 to 166 MB; an empty Node process takes 42 MB.

Before #8455's change the same `length.js` needed 5.5 s and 3.9 GB to start. The cause was one function, the realm's caller
for built-ins, with 110,185 instructions and 12,999 locals. With everything compiled in advance the start code took 9 ms.
The remaining 0.2 s of files that use `new` has the same cause on a smaller scale (18,700 instructions, 2,144 locals).

## The 54 sampled PlainTime files, linked and from source

In this section and the next, "from source" is the ordinary compile: library, harness and test as one text, with every switch of
the prototype off. Earlier sections used the prototype's shared operations for it wherever `proof.mjs` was loaded.

2026-12-22, 16:50 to 17:40Z, main 999d893268 with `prototype-src.patch`, 4 cores, load below 4. The image: 2,086,957 bytes, 2,168
functions, 114 shared operations, 50 s CPU to build, starts alone in 23 ms.

| Group | Files | Linked | From source |
|---|---:|---|---|
| compile as a consumer | 41 | 40 pass | 40 pass |
| of these, `get-prototype-from-constructor-throws.js` | 1 | traps | traps too: a gap of the compiler |
| refused before linking on this base | 13 | 12 load `temporalHelpers.js` (next section); `throws-if-time-is-invalid.js` spreads into `new` | the same refusal |

- **No false pass:** all 41 copies with the last assertion changed fail. 22 throw; 19 trap in the code that writes the
  assertion's message. From source, 15 of these 19 throw and 4 trap. The image
  is not the cause: `assert.sameValue(1, 2)` with `assert.js` alone traps on the ordinary path, because its formatter uses
  `JSON.stringify` on an unknown value and becomes an aborting body. The library's text in front, which has a member
  `toJSON`, happens to avoid that (checked with and without it).
- **CPU per file:** compile 1.9 s (median), 3.2 s (most); linking 0.08 s and encoding 0.14 s on average; loading the image
  about 1 s once per process. From source, all 41 files: 21 s (median), 17 to 39 s.
- **`new Proxy(...)` with `Temporal`, and `BigInt(5)`:** the two programs of the gate trap linked and from source, at the same
  kind of place (`WeakMap.get(proxy)`, `Number(bigint)`). They say nothing about the image.

### Compiler gaps the sample met, independent of the image

| Gap | Shortest program that traps without library and image (main 999d893268) | Covered by |
|---|---|---|
| `Number` of a BigInt | `Number(BigInt(5))` | PR 8469 (`tests/issue-8378.test.ts` has the case; not run here) |
| A bound function as `new.target` | `class A { constructor() {} } Reflect.construct(A, [], function () {}.bind())` | gone: passes on main 6e0105ee7 (2026-12-22) |
| A Proxy as key of a WeakMap | `new WeakMap().get(new Proxy({}, {}))` | issue 8578, PR 8548; with it `PlainTime.from(new Proxy(...))` passes |

The second stopped `get-prototype-from-constructor-throws.js`, the third every Temporal call that gets a Proxy.

### A consumer that uses something the library does not

Small programs, each with a wrong copy (2026-12-22). In the second column the consumer builds a shared operation the image
lacks and appends it, like a function of its own.

| Program | Image as it is | Missing operations appended |
|---|---|---|
| own `Proxy` with a `get` trap | passes, wrong copy throws | |
| `Map` and `Set`; `sort` and `reduceRight`; `Uint8Array` | refused by name | pass, wrong copies throw |
| `/^a+b$/.test(...)` | refused by name | traps: the matcher table has no slot for the consumer's literal |
| generator | refused by name (`g__generator__resume`) | refused by name |
| function with 18 parameters, called through a value | refused by name | refused by name: the shape is not reserved |

No program gave a wrong answer. Five more programs (async function, private field, `eval`, `JSON.stringify` of an unknown
value, object rest) are refused by the compiler before linking, with or without an image.

### Three causes found while measuring, each a rule for the plan

1. **A closure wrapper is identified by its signature.** The wrapper types of all signatures have one structure. The
   prototype matched types by structure and took the wrong one, so calls ended in the built-in caller, which then called
   itself without end. The first wrapper is also the root of all others, and it was whatever signature a program happened to
   make first. The root needs a fixed key.
2. **The iterator operations share state through locals of the function they stand in.** Lifted one by one they lose it.
   They stay in place, or the state becomes an operand. This concerns #8509.
3. **A dispatcher arm serves subtypes.** A closure with captures is a subtype of the wrapper of its signature, so the
   reserved arm is enough. A missing arm is only a missing signature.

## Files with `temporalHelpers.js`

2,792 of the 6,632 scanned Temporal files (42 %) load this harness file, 12 of the 54 sampled ones among them.

**From source it costs too much.** `assert.js`, `sta.js` and `temporalHelpers.js` alone, no library, no test (2026-12-22, load
below 3, one run each):

| Compiler | CPU | Bytes |
|---|---:|---:|
| PR heads 8484, 8478 and 8518 merged | 102 s | 2,120,171 |
| the same with PR 8397, file unchanged | 98.7 s | 2,069,641 |
| the same with the operations lifted (prototype) | 20.3 s | 603,809 |

An earlier version of this file gave 28.4 s for today's compiler. That run had the lifting switched on.

**Inside the image it works.** The image is made from the library and the three harness files. A test then declares the names
and is compiled alone. Base: the three PR heads (b9aad76f32, 4573084712, 52d357d6d2) with `prototype-on-three-prs.patch`; the
BigInt literals are written as calls in a copy.

| | |
|---|---|
| Image | 3.45 MB, 144 s CPU to build, starts alone in 52 to 89 ms |
| The 12 sampled files, linked | 11 pass, and the wrong copies of all 12 fail |
| The twelfth, `argument-convert.js` | traps linked and from source: `Number(bigint)` |
| Compile per file | 1.4 to 5.5 s CPU with three processes at once |
| Link and encode | 0.3 to 0.8 s CPU |
| Start | 0.1 to 1.5 s, most in files that use `new` with a spread list |
| The same files from source | 11 pass, `argument-convert.js` traps: the same verdicts. 122 to 211 s CPU each |

What the harness needs from the image:

- **Its top-level names must be bindings of the image.** A script's `var` is a property of the global object there. The
  prototype copies each into a `let` that a function reads. The plan needs a list of exported names per image.
- **Names a test does not include must stay invisible.** The consumer declares only what its `includes` provide.
- **Strictness.** Today a strict variant puts `"use strict"` in front of harness and test together. In an image the harness is
  compiled once, sloppy, and only the test is strict. That is what test262's `INTERPRETING.md` asks for: the directive goes in
  front of the test's own text.

## Size of the library as it grows

Measured by the author of the library on 2026-12-22, one run each, loaded machine, compiler 7fc6ff9a0c. Library plus one line of
program, compiled from source.

| Library up to | Bytes | Compile CPU | First start |
|---|---:|---:|---:|
| PlainTime (#8375, 7dea763bf9) | 532,004 | 13.9 s | 5.6 ms |
| Instant (#8504, 3d6e948f40) | 578,039 | 18.8 s | 6.5 ms |
| Duration (#8516, ee7a7d963c) | 616,885 | 22.5 s | 11.1 ms |
| PlainDate (#8520) | 703,916 | 31.1 s | 12.6 ms |

A type adds 39 to 87 kB and 4 to 9 s. Eight types come to about a minute of compile CPU (estimate).

## The complete library as one image

2026-12-22. Library: `claude/ir-8594-temporal-merged` at 8c0ccaf234, all eight types and `Temporal.Now`, 154,705 characters of
JavaScript. Compiler: the two prototypes (`prototype-src.patch`, `prototype-on-three-prs.patch`), not current main. Sample: the
4,603 files of `built-ins/Temporal`, sorted, every 45th: 103 files, 32 of them with `temporalHelpers.js`. Sloppy only. BigInt
literals written as calls. Three processes at once.

**One image for all types is enough.** No split by type.

| Image | Build CPU | Peak memory | Bytes | Starts alone in |
|---|---:|---:|---:|---:|
| Library, operations of 12 files | 71 s | 2.5 GB | 2,727,110 | 34 ms |
| Library and the three harness files, operations of the sample | 173 s | 3.9 GB | 4,172,919 | 53 to 215 ms |

No body of an image aborts by name.

| Linked | Pass | Compile, link and encode per file | Start |
|---|---|---|---|
| Library image, the 71 files without the helper | 61 | 3.2 s CPU in the median, 16.8 s at most | 122 ms, at most 942 ms |
| Library and harness image, all 103 files | 86 | 2.0 s CPU in the median, 6.3 s at most | 180 ms, at most 1,067 ms |

- A pass means: no error, and a trap put behind the last statement is reached. Of the 86, 70 got a copy with a wrong assertion;
  67 compiled and all 67 fail.
- From source one file without the helper takes 25 to 50 s CPU, one with it about 260 s (two measured).
- The slowest files of the library image are those with `propertyHelper.js` or operations the image lacks.

The 17 files that do not pass with the harness in the image:

| First reason | Files | From source |
|---|---:|---|
| arithmetic on a BigInt operand refused | 3 | the same for the 2 tried |
| `**` on an unknown value refused | 1 | the same |
| `module binding arg has no exact typed storage` | 1 | the same |
| a closure captures the loop variable `arg` without a capture field | 1 | the same |
| ToNumber of a Symbol or BigInt, or BigInt of an unsuitable value, aborts instead of throwing | 3 | aborts too, the 3 tried |
| a built-in called through a value has no arm | 3 | aborts too, the 1 tried |
| `a dynamic value flows into any` | 2 | **passes** |
| the string iterator is not in the image | 3 | **passes**, the 1 tried |

Only the last two rows come from linking, both rules for step 4:

- `Temporal` has no type in the prototype's consumer (`var Temporal;`). The consumer must see the declared type it has from source.
- The generator has to put every realm operation into the image, not only those the library or a listed file calls.

The reason for "a built-in called through a value" is read off the place of the abort, not traced to the built-in.

### Library alone in the image, helper compiled with each test

2026-12-22, the same 32 files with `temporalHelpers.js`, compiler tree with PR 8484 for `super(...args)`, two processes at once.
Variant A of the question below, measured.

| | Pass | CPU per file, median / most |
|---|---:|---:|
| From source (two files) | | about 260 s |
| **Library in the image, helper in the consumer** | **24 of 32** | **14.9 / 18.9 s** |
| Library and helper in the image | 24 of 32 | see the table above |

- The same 24 pass and the same 8 fail, each for the same reason, in both variants.
- Three of them also pass with the heap limited to 1,024 MB as in CI (peak of the process 2.6 GB, 17 to 21 s CPU each).
- 22 wrong copies: 4 do not compile, 18 fail, none passes.
- It fits the limit of a first compile (30 s), not that of a retry (10 s). A CI runner was not measured.
- **Not a clean run of the prototype:** the helper's two regular expressions were put first into the image's text. A consumer
  names a literal by its number in the image's table, so without that every file aborts at its start. With another order a
  consumer could get a wrong expression without a word. Step 4 has to append a consumer's own matchers or refuse; a number
  may never cross from one program to the other.
- The image held the operations of these 32 files. With those of three of them only, the first compile of a file took 12 to 55 s.

## Production plan

Third version, 2026-12-22, after two reviews by a fresh agent (first version: not ready; second: step 1 ready after text
fixes, the whole not ready). The findings are answered at the end. Conditions: #8455 and #8509 before step 4, #8373 (`Temporal` as a provided global) before step 7, #8375 (the
library).

Condition for the acceptance of step 7: a Proxy as key of a WeakMap (issue 8578).

Two deliveries:

- **First: an image of isolated library text.** This is the library alone (variant A below).
- **Second, an issue of its own: script text in an image.** This is what a test harness needs (variant B). It waits for the
  decision on PR 7526, and the first delivery does not depend on it.

### What an image is

A compiled program with no consumer: the realm, the library, the shared operations and the reserved function shapes. It is
stored as encoded Wasm sections and an index from keys to functions, types, globals and tags.

A consumer only appends. Checked on 2026-12-22 with `PlainTime/length.js`: the image's type, function, global and code sections
are byte for byte the beginning of the linked program's sections (1,770,107 bytes of code). Only the count in front of a
section, the element section and the start entry differ. The linker therefore copies bytes and never decodes a body.

What appending needs, each a check that refuses:

- The consumer brings no import the image lacks. An import would shift every defined index. On this path the exception tag
  is the only candidate: it is reserved as imported or defined, and both sides must agree.
- The consumer's declared function references are an element segment of their own.
- One new start function calls the image's initialization, then the consumer's.
- `finalizeInternalGcProgram` rewrites types across the module. It stays off for the image and for the consumer.
- Appended types form recursion groups of their own and refer to the image's types by index.

### Identity: what a key is

A resource has the same key in two programs only if it is the same thing. That is not so today: some keys are counters
(`signature:0`, `shape:0` in `native-source-closure-requirements.ts`), and a source's identity comes from its file name and
position. Matching by those would bind a consumer's closure to a wrong layout without a word.

| Resource | Key today | New key | Belongs to |
|---|---|---|---|
| Realm and runtime functions, globals, types | fixed name under the realm's key, which contains the source identity | the fixed name alone | image |
| String literal global | its text | unchanged | image if held, else consumer |
| Closure wrapper and its lifted function type | counter, name `__fn_wrap_<n>` | the lowered parameter and result types with their brand (`boolean`, `symbol`, `bigint` share a Wasm type with others) | image if held, else consumer |
| Root wrapper | the first signature a program happens to use | a fixed key and a type of its own | image |
| Capture shape | counter | the wrapper's key and the lowered capture types. Two logical shapes that lower alike are one shape: they are merged before anything is reserved. | image if held, else consumer |
| Cell of a captured variable that changes | its content, under a prefix with the source identity | the content alone | image if held, else consumer |
| Vector types, number format and f64 helpers | fixed names, partly with the source identity | the fixed name alone | image |
| Frames of async functions and generators | the unit's identity | the same under the text's namespace | whoever compiled it |
| Built-in metadata type | the request's id | the built-in's catalog id | image |
| Shared operation (#8509) | none on main | operation, constant operand and operand types | image if held, else consumer |
| Function, global and initialization of a source text | source identity and ordinal | the same under a namespace per text | whoever compiled it |
| Startup adapter | one fixed key | the same under the namespace | whoever compiled it |
| Exception tag | fixed | unchanged | image |

- **A match is checked, not trusted.** The index stores a digest of the descriptor (type structure, brands, signature,
  mutability). A key with a different digest is the refusal `image holds another <key>`.
- **The digest does not cover bodies.** A fixed name stands for one body only under the same facts and options. That is why the
  consumer is lowered with the image's facts, next section.

### Facts about the whole program

The compiler decides much by looking at every source: whether a global is untouched, whether `Math.floor` may be called
directly, whether a function needs `new.target`. The image cannot know its later consumer. Each kind of fact gets one rule.

**The consumer is lowered with the image's facts, not with its own.** A value of the library can be of a kind the consumer
never names, and a consumer lowered with a smaller set would have no arm for it. What the consumer's own text needs is
collected too, but only to refuse what the image does not hold. The prototype does the same by forcing both sides.

| Kind of fact | Fields in `programDynamicContracts` | Image | Consumer |
|---|---|---|---|
| Held | `programObjects`: families, method names, wrappers, primitives, object features | the generator's setting | takes the image's; refused if its text needs more |
| Restriction | `regexpUnbuiltMatchParts`, `namesUnheldSymbol` | none may be set, else the generator refuses | refused if its text sets one |
| Absent | `isPristineGlobal`, `foldsBuiltinMember`, `isolatedSymbolBinding` | asked of the isolated text alone; never used in a shared operation | asked of its own text; if the image may write a built-in, taken as "not absent" |
| Present, costs code | `coercesReceiver`, `observesNewTarget`, `catches`, `builtinCaller`, `sharedToPrimitive` | always set | always set |
| Owned by one text | `scriptVarProperties`, `evalGlobalNames`, `declarationValues`, `blockFunctions`, `topLevelThis`, `codeStrictness`, `carries`, literal dynamic code | about the text that was compiled | about its own text |
| Owner of a shared part | `toPrimitiveOwner`, the owner of the number format | the image | none: it calls the image's |
| Work at start | installing the built-in caller, draining the job queue | installs the caller | does not install it again; drains the queue at the end of its own initialization |

- **"Isolated library" is a property of a source text, in both ways of compiling.** Such a text does not see changes a program
  makes to built-ins, as far as the compiler decides it: the facts of the kind "absent" are asked of that text alone. This
  holds in an image and also when the driver puts the library in front, so an unrelated missing key cannot change a result.
  A caller declares a text isolated; for Temporal the specification asks for it. In this plan "from source" means with the
  library declared isolated.
- **What the library reads at run time it keeps itself.** That is written in the library (#8375), never done by the generator.
- **A library may write to a built-in, but then the consumer gives up the shortcuts.** The existing predicate is careful: a
  `defineProperty` with a computed key counts as a write of every key. The library of #8375 has two such calls
  (`Object.defineProperty(Temporal, name, ...)`), so a refusal would refuse the library itself. The image stores the
  predicate's answer. A consumer whose image may write reads the built-in and compares, which is right in every case and
  costs a little time.
- **Two facts of the kind "present" are not free.** Found in the review of step 2 (#8606), by reading: with
  `observesNewTarget` a `new` on a Proxy without a `construct` trap aborts, and with `catches` a throw the carrier has no kind
  for and a read of `stack` are refused. Step 4 builds these cases before it sets both facts always.
- **The record of facts is one closed type.** Each field says which kind it is, so a new fact does not compile
  until someone decides.

First check, 13 programs that replace a built-in or add to a prototype (2026-12-22, main 999d893268 with the prototype):

| Program | Linked | From source |
|---|---|---|
| `Math.abs`, `Math.trunc` and `Math.floor`, `slice` (own use, and use by the library), `join`, `Number.prototype.valueOf`, a value on `Object.prototype` | pass (7) | pass (7) |
| `WeakMap.prototype.get` replaced, then `t.hour` | throws | throws: a gap of the library (#8375), it must keep the original |
| `delete Math.floor`, then `"floor" in Math` | traps | traps |
| `globalThis.Number = ...` | refused | refused |
| `Number.isFinite` replaced (2) | traps | refused |
| getter defined on `Object.prototype` | traps | passes |

No program gave a different answer. In the last three rows linking is worse, and step 5 has to settle both causes:

- A refusal must stay a refusal when the text is compiled as a consumer. It may not turn into an abort at run time.
- The shared form of `Object.defineProperty` drops what the site knows and then aborts for `Object.prototype`. A shared
  operation (#8509) must cover what the operation in place covers, or stay in place.

### A missing key

- **An operation, wrapper, capture shape or string literal the image lacks is built by the consumer** and appended. The
  compiler knows the image's keys before it lowers, so one pass is enough. An appended wrapper needs a dispatcher arm the
  image does not have, so a function of an unreserved shape is refused instead.
- **Everything else is a refusal** with the key: `image lacks <key>`. The linker never substitutes.
- **For a user's program** the driver then compiles from source with the library in front. That is slow and has no limit.
- **In a test262 run there is no second compile.** The row fails with the refusal as its reason. From source such a file would
  run into the time limit (30 s, retry 10 s) or the memory limit (1,024 MB) and hide the cause.

### Modules

| Module | Concern | Reuses |
|---|---|---|
| `src/ir/program/program-facts.ts` (new) | the closed record of whole-program facts, their kind, the comparison | the answers of `programDynamicContracts`, moved out of its body |
| `src/wasm/physical/module-reservations.ts` | keys, descriptors, reservation against an image: a held key answers the image's index | the existing ledger; no second one |
| `src/wasm/image/format.ts` (new) | read and write the stored image | `src/emit/encoder.ts` |
| `src/wasm/image/link.ts` (new) | append sections, element segment, start function | section encoders of `src/emit/binary.ts`, exported instead of copied |
| `src/compiler/program-image.ts` (new) | generator: texts and options in, image out | the ordinary Prepared pipeline |
| `src/compiler/ir-program-driver.ts` | takes an image as an option, refusal or fallback | |
| `scripts/build-program-image.mjs` (new) | command for CI and release | cache directory of `prewarm-test262-harness-providers.mjs` |

What exists and why it is not the base:

- **`src/emit/object.ts` and `src/link/`** relocate every index of an object. Appending needs no relocation, since the consumer
  is compiled against the image's indices. The linker also cannot read GC types.
- **`linked-provider-runtime.ts`** links at run time through host imports. Standalone has no host.

What this removes: the counters in closure keys, and the realm's rule that the first signature becomes the root wrapper.

### Steps, one issue and one PR each

| # | Step | Done when |
|---|---|---|
| 1 | Keys from content, root wrapper with a type of its own | Two programs compiled apart give one key to the same resource; a test compares keys over a set of programs, brands and merged shapes among them. Output changes only by the root type. Useful alone: no counters, and the root no longer depends on the first signature. |
| 2 | The record of facts with its kinds | Output byte-identical. A field without a kind does not compile. |
| 3 | Isolated library text in one program with its consumer | Moved behind step 7, see "Step 3 is not needed first". |
| 4 | Smallest link from end to end: image format, functions declared without a body, reservation against an image, append | A small library in `tests/` and a consumer, through the public compile option. Memory was measured first, see below. |
| 5 | Digests, comparison of facts, all refusals, appended operations | One program for every refusal. A consumer that gets a value of a kind it never names. The programs that replace built-ins. |
| 6 | Generator, command, CI artifact | Same input, same bytes. Its peak memory fits the CI step. |
| 7 | Driver and test runner for `Temporal`, library only | The acceptance below. |

No step leaves an export without a user: the gate for dead exports does not count tests. Format, bodyless functions and append
therefore come together in step 4. If it grows too large for a review, it is split by resource kind, never by layer.

Quality, for every step: no list of names in the compiler or the linker; no knowledge of test262; no second ledger or encoder;
new modules below the size budgets without a grant.

### Step 3 is not needed first

2026-12-22, on 2941b5a9c (step 2 on PR 8536). Only a compile from source with the library in front needs a text that is
isolated from the rest of its program. An image compiles the library alone, and a consumer is compiled alone, so each asks
the facts of the kind "absent" of its own text without a new mechanism.

It would also not work yet for Temporal: a class in a program of more than one source is refused (issue 7842,
`prepared-class-refusals.ts`), and the library consists of classes. Checked with two sources: a program that replaces
`Math.floor`, `Math.abs` or `Math.trunc` changes what the library in the other source computes. That is the case step 3 has
to answer once there is a compile from source to fall back on. Until then a key the image lacks is an error for a user's
program too.

The rule for a consumer stays in step 5: where the image may write a built-in, the consumer does not take it as absent.

### Memory of a worker, the condition of step 4

2026-12-22, prototype compiler, library image with 122 operations, 12 sampled files in one process, one of them refused:

| Limit of the JavaScript heap | Result | Peak of the whole process |
|---|---|---:|
| 1,024 MB, as in CI | the 11 others pass | 1,568 MB |
| 768 MB | the 11 others pass | 1,527 MB |

The image as JavaScript objects takes 106 MB of heap and about 27 MB outside it. Without the function bodies, which the linker never decodes, nothing
measurable remains. CI limits the heap, not the process. So the condition holds and step 4 may start.

### Acceptance

- **Correctness.** The sampled files give the same verdict linked and from source, compared side by side with the kind of
  failure. Wrong copies fail. What the image holds beyond the ordinary realm cannot be observed (own keys, `in`, `typeof`).
- **Time.** The gate was at most 2 s added CPU and 100 ms start. The prototype needs 1.9 s in the median and 3.2 s at most to
  compile, and starts in 48 ms in the median and 451 ms at most. Kept for the median. The slowest file must stay below 8 s
  CPU in a fresh process on a CI runner, so that it fits a retry; that is a limit for the test run, not a goal. No start may take longer than 500 ms.
- **Memory.** A worker with the image stays below its 1,024 MB. Measured with the prototype: it does, see above.

### Storage and cache

- Key: hash of the compiler bundle and of the complete input of the generator, which is every text in order, its kind, its
  exported names, the settings and the options. A different key is a miss, never a near match.
- Built in CI with the harness providers and handed on in the same artifact, locally on first use, for npm by the release
  script. Never committed.
- About 1 min CPU per key. The Wasm is 2.1 MB, about 0.5 MB compressed.
- Reserved shapes: up to 15 parameters and 15 arguments. A scan of 6,632 Temporal files with their harness found 14 at most.

### The harness in the image: a question for the project lead

2,792 of 6,632 Temporal files load `temporalHelpers.js`, which takes about 100 s to compile today. Two ways:

- **A, library only in the image.** The harness is still compiled with each test. 58 % of the files profit. The other 42 %
  compile the helper themselves: measured at 15 s CPU in the median. Nothing about the measurement changes.
- **B, library and harness.** All files profit, 1.4 to 5.5 s per file. The measurement changes: harness and test are no longer
  one text. CLAUDE.md already knows such a mode, `TEST262_ORACLE_MODE=linked`, and expects a small disagreement with the
  whole text.

What B needs beyond A:

- **Script text as a second kind of text.** Harness files share one global scope: `temporalHelpers.js` calls `assert`. Their
  `var`s are properties of the global object, and a test can overwrite, redeclare or delete them. Library rules do not fit:
  in script text no built-in may be taken as untouched.
- **Strictness.** Today `"use strict"` stands before harness and test together. In an image only the test is strict. test262's
  `INTERPRETING.md` puts the directive before the test. This moves verdicts by itself, so it lands first and from source.
- **Runner.** `tests/test262-shared.ts` forces the mode `honest`; `scripts/test262-worker.mjs` refuses every precompiled part on
  the strict path (`PREPARED_TRANSPORT_INVALID`); `scripts/test262-prepared-request.mjs` reports job and source hash only and
  would add the image's key. A row says whether an image was used.
- **A comparison from source.** One file takes 120 to 165 s CPU and up to 6 GB, so it runs in a job of its own with its own limits.
- **Start time.** 492 ms in the median, 1,054 ms at most, mostly in `new` with a spread list.

### Answers to the review

| Finding | Answer |
|---|---|
| Keys are partly counters | Accepted: section "Identity", step 1, digest check |
| Only `programObjects` was compared | Accepted: section "Facts", step 2, programs that replace built-ins |
| The generator may not bind built-ins | Accepted: the library does it |
| Fallback from source cannot work in CI | Accepted: a refusal is the row's result |
| Precondition not shown | Accepted: all 41 files and all 12 helper files have now run from source, with the same verdicts |
| Gate changed without a reason | Accepted: gate kept for the median, limit explained |
| Cache key lacks harness, order, names | Accepted |
| Script semantics open | Accepted: second delivery |
| Conditions for appending missing | Accepted, and the byte copy is checked |
| No target structure | Accepted: section "Modules" |
| Steps too large | Accepted: seven steps |
| CI variants uneven | Accepted: A first, costs of B named |
| Wrapper signature undefined | Accepted: lowered types with brands. The merged smallest argument count has no reader outside `native-closures.ts` (searched on main 1fe6d49b9), so it is not checked |
| Second review: which facts the consumer is lowered with | Accepted: the image's |
| Second review: isolated text means something else in the fallback | Accepted: a property of the text, step 3 |
| Second review: "may not write a built-in" cannot be decided | Accepted: checked, the library itself would be refused; the consumer gives up the shortcuts |
| Second review: gaps in the key table, kinds of facts | Accepted: brands, cells, merged shapes, frames; seven kinds |
| Second review: steps 2 to 4 leave dead exports | Accepted: new order |
| Second review: direction `src/wasm/image` to `src/emit` | Open: checked against `compiler-boundaries.json` in step 4 |

### Open

- `Temporal` is in `STANDALONE_ABSENT_GLOBAL_NAMES` (`provided-global-name.ts`). With PR 8480 `"Temporal" in globalThis` and
  `Object.hasOwn(globalThis, "Temporal")` answer false until #8373 removes the name there.
- Regular expression literals of a consumer: the matcher table is numbered per program, see "Library alone in the image".
  `temporalHelpers.js` has two, so delivery 1 needs them.
- Generators of a consumer: their resume functions need the key of a consumer's own function. Until then they are refused.
- The script's own global properties (`var` and function declarations at the top level) are data in the realm today. In a
  consumer its initialization has to define them. Delivery 1 needs this; it belongs to step 5.

## Corrections to earlier premises

- The type list that was rebuilt for every instruction check cost about 2.8 of 14.2 s in a saved profile. PR 8398
  removes it. #8448 was dropped for that reason.
- The superset consumer took 11.7 s CPU at e235dbfa0d and 5.5 s on the base above (best of 3). The difference also holds
  whatever else changed on main in between.

## Found on the way

- `10n ** 3n` ends in an internal invariant error ("exponentiation operand demoted after claim") instead of a refusal.
  Reproduce: compile `var a = 10n ** 3n; if (a !== 1000n) throw 1;` for `standalone` with
  `wholeProgram: { kind: "prepared-program-required", version: 1 }`. Seen at e235dbfa0d.
