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

Not shown yet: the 54 sampled files, a Proxy and a `BigInt(5)` consumer.

## Files with `temporalHelpers.js`

2,792 of the 6,632 scanned Temporal files (42 %) load this harness file, 12 of the 54 sampled ones among them. No file in the
table above does.

2026-12-22, about 16:15 to 16:25Z, on the heads of three open PRs merged together (b9aad76f32, 4573084712, 52d357d6d2):

- Four things in it are refused on main: `??` (PR 8478), a captured `const` object literal (PR 8518), `super(...args)`
  (PR 8484), and BigInt literals such as `7n`. No PR was found for the last one.
- With the literals written as `BigInt("7")`, the harness files alone (`assert.js`, `sta.js`, `temporalHelpers.js`) compile from
  source without the library: **28.4 s CPU, 603,809 bytes** (one run, load about 14).
- That text is the same in every test. Compiled from source with each test it breaks the 10 s limit on its own, with or
  without an image for the library.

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

## Production plan

To be read by a fresh reviewer before code. Precondition: the 54 files give the verdicts they give from source.
Dependencies: #8455 and #8509 (the consumer calls shared functions), #8373 (`Temporal` as a provided global), #8375 (the
library).

### What an image is

A compiled program with no consumer: the realm, the library, the shared operations and the reserved function shapes. It is
stored as encoded Wasm sections and an index. The index maps a stable key to a function, type, global or tag.

A consumer only appends. Its types, functions, globals and element entries come after the image's, so no index inside the
image changes and the image's code is copied as bytes. The prototype decodes and encodes the whole module instead, which
costs 0.8 to 1.2 s per file; copying should save most of that (not measured).

### Who builds it, and when

- One script, `scripts/build-program-image.mjs`, next to `prewarm-test262-harness-providers.mjs`.
- CI builds it in the job that prepares the harness providers and hands it on with the same artifact. Its directory is
  already keyed by the hash of the compiler bundle.
- Locally it is built on first use, into the same cache directory.
- The npm package contains the image, built by the release script. It is never committed.
- Key: hash of the compiler bundle, the library source, the generator's reservations and the compile options that change
  code. A different key is a miss, never a near match.
- Cost: about 1 min CPU per key. Stored by the prototype it takes 17.9 MB, 1.1 MB compressed; the Wasm alone is 1.7 MB,
  0.5 MB compressed.

### The generator

It compiles the library as a source of its own, with its own scope, so that its 137 top-level names do not meet the
consumer's. It then reserves what a consumer may need:

- every shared operation. #8509 defines them as a closed list, so the generator walks that list. The prototype collected
  them from sample files, which cannot be complete.
- every function shape and dispatcher up to 15 parameters and 15 arguments. A scan of 6,632 Temporal files with their
  harness files found at most 14 of each; 2,792 of them load `temporalHelpers.js`, which has a function with 14 parameters.
- the realm with every value the consumers may name, minus what does not fit (today 30 of 191 method names; #8455 should
  lift that limit).

The library reads built-ins such as `String.prototype.slice` through the realm. A consumer that replaces them would change
Temporal. The generator therefore binds them when the image is initialized. Owner of that change: #8375.

### Linking rules

The four special cases of the prototype, each replaced by a rule:

| Special case in the prototype | Rule |
|---|---|
| The consumer's own `var Temporal` is the image's | A provided global (#8373) is a reference to an export of the image. The consumer owns no storage for it. |
| Two functions of the image have one name (`__str_equals`) | Functions, globals and types are matched by the key they were reserved under. Names are for debugging only. |
| A check that the image's dispatcher knows the consumer's function shapes | Shapes are keys as well. An unreserved shape is a missing key. |
| Functions the consumer declares but never calls | Only what the consumer's emitted code refers to is looked up. |

One rule outside the linker: a function that is only declared has no body in the IR, so no pass can copy a placeholder into
the consumer. The prototype had bodies that abort, and the inliner copied one.

### A missing key is a refusal

- The linker answers with a named refusal: `image lacks <key>`. It never substitutes and never guesses.
- Before that, the consumer's facts are compared with the image's (`programObjects`: held families, method names, facts that
  take something away). A fact outside is the refusal `image does not hold <fact>`.
- The driver then compiles the program from source with the library in front. That is slow but correct.
- The test run reports how many files were refused, by key. A growing number fails the check, so that a gap does not hide
  as a slow file.

### What the runner needs

- The worker reads the image once per process and passes it as a compile option. The first file of a process pays about
  0.5 s.
- A retry in a fresh process costs up to about 8 s CPU on the loaded development machine, with loading the compiler. That
  leaves about 2 s to the limit of 10 s. A CI runner has to be measured before the runner change is merged.
- Files that do not use `Temporal` do not touch the image.

### Steps, one PR each

1. Reservation keys as the identity of functions, globals and types, and declared functions without a body.
2. The image as compile input and output, append-only linking, the refusals. Tested with a small library in `tests/`.
3. The generator and the CI artifact.
4. The driver and the test runner use it for `Temporal`.

### Acceptance

- Correctness: the PlainTime files give the same verdicts linked and from source. Copies with a changed expected value fail.
  A consumer cannot observe what the image holds beyond the ordinary realm (own keys, `in`, `typeof`). A consumer that
  needs a missing key is refused by name.
- Cost: at most 8 s CPU per file in a fresh process on a CI runner, start at most 250 ms.
- Quality: no list of names in the linker; the generator walks the lists of #8509 and has none of its own.

### Open

- `Temporal` is in `STANDALONE_ABSENT_GLOBAL_NAMES` (`provided-global-name.ts`). With PR 8480 `"Temporal" in globalThis` and
  `Object.hasOwn(globalThis, "Temporal")` answer false until #8373 removes the name there.
- Regular expression literals of a consumer: the matcher table needs slots a consumer fills. 2,793 of the scanned files
  have one, nearly all through `temporalHelpers.js`.
- The script's own global properties belong to the consumer's initialization and need the same treatment.

## Corrections to earlier premises

- The type list that was rebuilt for every instruction check cost about 2.8 of 14.2 s in a saved profile. PR 8398
  removes it. #8448 was dropped for that reason.
- The superset consumer took 11.7 s CPU at e235dbfa0d and 5.5 s on the base above (best of 3). The difference also holds
  whatever else changed on main in between.

## Found on the way

- `10n ** 3n` ends in an internal invariant error ("exponentiation operand demoted after claim") instead of a refusal.
  Reproduce: compile `var a = 10n ** 3n; if (a !== 1000n) throw 1;` for `standalone` with
  `wholeProgram: { kind: "prepared-program-required", version: 1 }`. Seen at e235dbfa0d.
