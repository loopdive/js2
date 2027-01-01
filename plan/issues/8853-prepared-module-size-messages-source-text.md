---
id: 8853
title: "Half of the compiled Acorn module is error messages and function source text"
status: ready
sprint: Backlog
created: 2026-12-23
updated: 2026-12-26
priority: medium
horizon: m
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
parent: 7682
related: [2083, 7756, 7993, 8327, 8445, 8841]
# 2026-12-23, slice 2: the public option with its description (4 lines), and one import where the pass is called.
loc-budget-allow:
  - src/index.ts
  - src/ir/prepared-program/program-source.ts
---

# #8853 — the text a Prepared module carries

Slices 1 to 3 are done, see [slice 1](#result-slice-1), [slice 2](#result-slice-2) and [slice 3](#result-slice-3).
Slice 4 is not started.

## Problem

Acorn alone, compiled on the Prepared path (standalone, WasmGC), has 2,857,064 bytes, and 2,421,082 after
`wasm-opt -Oz`. About half of the smaller one is text that the program almost never reads. Size decides where a module
can run: Shopify, for example, refuses a function above 262,144 bytes.

## Measurement

Main 150b81f6, 2026-12-23, `acorn.mjs` 8.16.0 (230,947 UTF-16 code units) with `PREPARED_OPTIONS` of
`tests/dogfood/acorn-prepared-walls.mjs`, no driver and no input files. Sections of the two modules:

| Bytes | As compiled | `-Oz`, no debug names |
| --- | ---: | ---: |
| Globals | 1,419,397 | 1,417,282 |
| Code | 1,372,547 | 1,000,178 |
| Names | 52,919 | 0 |
| Whole module | 2,857,064 | 2,421,082 |
| gzip -9 | 630,445 | 360,216 |

The strings among the globals, as compiled. The bytes are the `i32.const` operands, computed from the text form:

| Text | Strings | Code units | Bytes |
| --- | ---: | ---: | ---: |
| `Cannot read / set / assign / create … '<name>' …` | 4,467 | 258,866 | 745,652 |
| Source text of functions (starts with `function`) | 315 | 156,627 | 416,945 |
| All strings | 6,710 | 447,835 | 1,258,875 |

- The 4,467 messages are all different, but they are a few sentences for 569 property names.
- A nested function's source text is also part of the text of the function around it.
- A code unit costs 2.8 bytes: each is an `i32.const` of an `array.new_fixed`. There is no data section.

**Linear memory has twice the code.** Measured by the linear memory lane on the same day, Acorn alone (its build of
Acorn on WasmGC has 2.73 MB; commit not recorded):

| | As compiled | `-O3`, no debug names | `-O3` + Brotli |
| --- | ---: | ---: | ---: |
| WasmGC | 2.73 MB | 2.53 MB | 283 kB |
| Linear memory | 4.05 MB | 3.04 MB | 340 kB |

Before `-O3`, linear memory has 2.36 MB of code, against 1.20 MB on WasmGC, and 1.56 MB of data. Its ten largest functions
are 0.42 MB. The cause is not known.

## Cause

- **Messages.** The access arms build the finished sentence for each key at compile time: `propertyReadError`
  (`src/ir/program/dynamic-property-read-base.ts:9`), and `readOnly`, `nullish` and `absent` in `constantWrite`
  (`src/ir/program/dynamic-member-access.ts:535`). Each sentence becomes a literal of its own.
- **Source text.** Since #8327 a function of a JavaScript file keeps its text for `Function.prototype.toString`, whether
  or not the program can reach that method.

## Implementation Plan

Four slices, each its own PR. Slices 1 and 2 are independent of each other.

1. **Messages from a template.** One module owns the message families. The throw gets the family and the key, and the
   sentence is put together when it is thrown, by one shared runtime function per module. The keys are constants of the
   program already. The arms of read and write call this module instead of writing template strings, so the duplicate
   between the two files goes. Both backends get it, because the change is in the neutral IR.
2. **Source text only when it can be read.** Leave the text out where the program provably cannot observe it. A conversion
   of a function to a string observes it too, not only `toString` by name, so an unknown use keeps it. Add a compile
   option that leaves it out always. §20.2.3.5 allows that: without `[[SourceText]]` the answer is the NativeFunction form.
   `sourceText` in `src/ir/program/dynamic-value-chains.ts` aborts today for a source function without a text; under the
   option it has to answer that form.
3. **Denser constants.** Measure what a data segment (`array.new_data`) saves on what is left. It is not a constant
   expression, so a string global needs another way to be initialized; check start-up time before choosing it.
4. **Linear memory's code.** Compare the ten largest functions with the same functions on WasmGC, name the causes, and
   file an issue for each. No change to code generation in this slice.

## Acceptance criteria

- Every error message is the same as before, for reads and writes on undefined, null, primitives, objects and functions,
  on both backends.
- Without the option, `toString`, string conversion and `+` of a function give the same answers as before.
- Acorn's corpus: 23 of 23 files and 2 of 2 API cases on both backends. No test262 row lost.
- Acorn's module size before and after each slice, on both backends, in the result. A size test pins that a second
  property name adds no second sentence.
- Acorn's warm self-parse is not slower, measured in one run with the base.
- Code quality: one owner for the messages, no backend condition in the neutral part, no template string left in the arms.

## Expected gain

Estimate, not measured: slices 1 and 2 together remove at most 1.16 MB, which leaves about 1.26 MB on WasmGC after `-Oz`.
Slice 2 gives Acorn its share only if its functions are shown never to be converted, or with the option. Acorn does not
reach Shopify's limit this way: 1.0 MB of it is code. Smaller programs start lower: a discount function of three
statements has 49,458 bytes after `-Oz`, 24,263 of them globals.

## Result, slice 1

Measured 2026-12-23 on main 120c43a825 and this branch, in one container (Node 22.24, 4 cores), Acorn 8.16.0.

| Module | Base | Slice 1 | |
| --- | ---: | ---: | ---: |
| Acorn alone, WasmGC, as compiled | 2,777,904 | 1,941,438 | -30.1 % |
| Acorn alone, WasmGC, `-Oz` | 2,441,152 | 1,600,703 | -34.4 % |
| Corpus driver, WasmGC, as compiled | 3,345,553 | 2,498,955 | -25.3 % |
| Corpus driver, linear memory, as compiled | 4,242,558 | 3,280,195 | -22.7 % |
| A strict-mode program of three lines, WasmGC | 49,817 | 48,331 | -3.0 % |

- Both backends: 23 of 23 syntax trees and 2 of 2 API cases, as the base.
- Warm self-parse, both modules alternating in one process, the order swapped, four runs per backend: the same within the
  noise (WasmGC 68.8 to 77.5 ms for the base, 70.7 to 75.4 ms for slice 1).
- Start of the WasmGC corpus module, median of 15: 27.6 ms before, 15.1 ms after. V8's compile call: 14.8 and 7.9 ms.

What changed:

- `src/ir/program/dynamic-property-errors.ts` owns the five sentences (read, set, assign, delete, create). A site passes the
  property's name; one shared function per sentence and receiver kind makes the TypeError, and the site throws it.
- `__property_read_base` takes the key instead of two finished messages. The fused reader on top of it
  (`fused-property-read.ts`) already has the key, so its table of message pairs, and the limit of 4,096 entries, are gone.
- A program without shared functions puts the message together at the site. Three such modules of about 23 kB changed by
  -7, +13 and +267 bytes.
- A failing access names its property by a constant of its own. Using the access's key a second time keeps it in a
  local, and the passes that specialize reads know one by its constant key: 23 tests failed on that first version.

Review by an agent with fresh context, 2026-12-23: two must-fix findings, both fixed. The read of `o.x += 1` and `o.x++`,
whose key is in a local, was no longer fused (now pinned in `issue-7756`), and a helper duplicated `namedKey`.

Left for later: a fused read still passes a third operand that carries no value any more. Seven passes tell a read by it, and
the open pull requests of the fast Acorn lane (8393 and those stacked on it) change the same places, so it goes after them,
with the comments there that call it a diagnostic index.

## Result, slice 2

Measured 2026-12-23 on slice 1 with main 645a718e0 merged in, in the same container.

| Module | Slice 1 | With `omitFunctionSource` | |
| --- | ---: | ---: | ---: |
| Acorn alone, WasmGC, as compiled | 1,942,566 | 1,516,621 | -21.9 % |
| Acorn alone, WasmGC, `-Oz` | 1,601,166 | 1,175,135 | -26.6 % |
| Corpus driver, WasmGC, as compiled | 2,497,990 | 2,064,964 | -17.3 % |
| Corpus driver, linear memory, as compiled | 3,279,208 | 2,893,684 | -11.8 % |

- **Acorn needs the option.** Without it, Acorn's module is byte-identical to slice 1: it holds code that may convert a
  function to a string, for example `String(input)` of a value of any type, so its texts stay.
- With the option, both backends give 23 of 23 syntax trees and 2 of 2 API cases.

What changed:

- `src/ir/program/function-source-demand.ts` runs once all functions of a program are lowered. One contract reads a source
  text, and only lowered code calls it. Where no function calls it, function objects are created without their text.
- The compile option `omitFunctionSource` leaves the texts out always. Every function then answers
  `function () { [native code] }`. It holds for Prepared programs only, so the command line has no flag for it.
- `retarget-calls.ts` has `replaceCalls`, the walk that `retargetCalls` and the new pass share.

Review by an agent with fresh context, 2026-12-23: no wrong answer found. Fixed: the pass did not look into async states
(no program reached that), it had a copy of the walk in `retarget-calls.ts`, and the tests covered one backend.

## Plan, slice 3

Measured 2026-12-26 on main 611d14cef: Acorn's self-parse as an esbuild bundle (`format: "iife"`), WasmGC, optimized, has
3,297,711 bytes, of which 2.6 MB are texts. The bundle's source is in it several times: as the text of the function
around everything, and again for every function in it.

- **Where.** `src/backend/wasmgc/texts/`, a pass over the finished WasmGC module, after the startup that runs while
  compiling. The passes that know a string by its global are done then, so none of them changes. What the startup read is
  among its objects already, and the texts that only it needed are gone.
- **Which** (`literal-texts.ts`). Strings of more than 64 units that code only keeps as a source text, and of more than
  256 units where code reads them, because reading a stored text takes a call. Nothing, if that saves under 512 units.
- **Storage** (`text-store.ts`). One passive data segment. Every code unit is written as UTF-8 writes a character of that
  number: ASCII takes one byte, half of a surrogate pair is possible, and a text can begin and end at any unit. A text that
  is part of another one is a place in it, found by its pieces of 32 units and not by a search through everything.
- **Use** (`text-reader.ts`). The global holds a small object with the place. The string is made on first use and kept
  there.
- **Source texts.** A function object keeps the small object, and the string is made when the field `[[SourceText]]` is
  read. So `toString` answers the exact text, and a program that never asks never makes it.
- **Reuse.** `ModuleAdditions` (before: `LoaderModule` of the startup) takes what a pass adds, now with parameters.
- **Not covered:** a library compiled for other programs and a program on top of one, a relocatable object, and a separate
  RegExp module. They are joined with a second module and keep their strings as before. Linear memory has its own form.
- **Quality.** No knowledge of texts in other passes; one encoder, one decoder, one kind of stored text.

## Result, slice 3

Measured 2026-12-26 on main b531bc09c and this branch, Node 25.9, Wasmtime 52, 4 cores, both builds with `-O3`.

| Bundle of Acorn's self-parse | Base | Slice 3 |
| --- | ---: | ---: |
| Module, with function names | 3,344,652 | 1,662,091 |
| gzip -9 | 478,733 | 401,973 |
| `new WebAssembly.Instance`, median of 9 in V8 | 28.6 ms | 2.6 ms |
| `new WebAssembly.Module`, median of 9 in V8 | 26.9 ms | 2.3 ms |
| Parse, a round in V8 / Wasmtime | 110 / 249 ms | 108 / 249 ms |

A program that started while compiling is as large as before where its start read the texts: they are among its objects,
with two bytes a character (left for a later slice). A loop that reads a constant of 100 characters is as fast as before.

A reviewer with fresh context found four faults in the first version, all fixed: the pass ran before the startup, which
then gave up on programs with more than about 36,000 characters and wrote texts twice; loops read constants 3.5 times
slower; and the search for repeated texts took quadratic time.
