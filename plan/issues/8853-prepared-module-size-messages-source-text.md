---
id: 8853
title: "Half of the compiled Acorn module is error messages and function source text"
status: backlog
sprint: Backlog
created: 2026-12-23
updated: 2026-12-23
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
---

# #8853 — the text a Prepared module carries

Planned only. New compiler work is paused (project lead, 2026-12-23), and the project lead has not yet decided whether
this one starts.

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
