---
id: 8635
title: "Program image: compile a library once and append a consumer to it, smallest case from end to end"
status: in-progress
created: 2026-12-22
updated: 2026-12-22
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

## Implementation Plan

Base: `claude/ir-8606-program-facts` (PR 8570), which needs PR 8536. Merged with main when both have landed.

### Scope

In: one isolated library in `tests/`, consumers that read its top-level names, call its functions, build and receive its
objects, throw and catch, and hold closures, string literals and regular expression literals of their own.

Not in: a missing shared operation built by the consumer, one test per refusal and digests over all descriptors (step 5),
the command and the CI artifact (step 6), `Temporal` and the test runner (step 7, issue 8373).

### Flow

1. The image is compiled as an ordinary Prepared program with `held` and `costs` of the facts record (8606) set by the
   generator to everything the realm can serve, instead of what the text spells.
2. The ledger's reservations, keyed since 8584 by content, are the index: key, kind, index, and the descriptor the ledger
   already snapshots. The bytes are the ordinary output of `emitBinary`, split into sections.
3. A consumer is prepared with the image's `held` and `costs`, and with its own `absent`.
4. Its ledger is opened on the index. A key the image holds answers the image's index. A new key is appended after it.
5. The linker writes the image's sections unchanged, the consumer's entries behind them, new counts, one element segment and
   one start function that calls the image's start and then the consumer's.

### Modules

| Module | Change |
|---|---|
| `src/wasm/physical/module-reservations.ts` | The constructor takes an optional index. A held key returns a token marked as held: its position is the image's, `seal` does not ask for its body, and a fill of it is refused. `holds(token)` lets a producer skip the body. |
| `src/wasm/image/format.ts` (new) | The stored image: sections as bytes, the index, the facts, the start function. Read and write. |
| `src/wasm/image/link.ts` (new) | Appends. Knows sections and counts, no key and no name. |
| `src/emit/binary.ts` | The encoders of a section's entries are exported and take the entries to write; used by both. |
| `src/ir/dynamic/source-program-facts.ts` | `held` and `costs` can be given instead of computed. |
| `src/ir/prepared-program/program-consumer.ts` | Producers skip bodies of held functions, in one place: where a pack is filled. |
| `src/compiler/program-image.ts` (new) | Text in, image out, and image plus consumer in, module out. |

Nothing is built twice: no second ledger, no second encoder, no relocation, no list of names.

### Three problems the prototype showed, and their rule

- **Regular expression literals.** `__regexp_create_matcher` takes the number of a literal in its program
  (`native-regexp-literals.ts`). A consumer's literal 0 is therefore the image's literal 0: a wrong expression without a word.
  Rule: no number of a program crosses into another one. The site passes the program's own word arrays, and the matcher has no
  table. If that costs measurable time in a program without an image, the consumer appends a matcher function of its own.
- **The string iterator was missing in the image** although a consumer needed it, because the realm holds only what a text
  asks for. Rule: the generator's setting covers every optional part of the realm, taken from the closed types that name
  those parts, so that a new part does not compile until someone decides. A consumer that still needs a missing part gets
  `image lacks <key>`.
- **A library's name has no type in the consumer.** The prototype wrote `var Temporal;`, and `"" + Temporal.x()` was then
  refused, which passes from source. Rule: the image's top-level names are declared to the checker with their types, and
  their value is read from the image's binding by its key. Which text declares them is decided for `Temporal` in issue 8373;
  here the test library brings its declarations.

### Order of work

1. Regular expression literals without a program's number. Correct on its own, and measurable without an image.
2. Facts given from outside, and the setting that holds everything.
3. Ledger on an index, format, linker, driver, test: together, since none has a user without the others.

If 1 turns out to change output or time of ordinary programs, it becomes a PR of its own before this one.

### Acceptance

Correctness

- The test library and at least 12 consumers give the same result linked and from source, where a consumer from source is one
  text with the library in front. Among them: a closure of the consumer called by the library, an object of a kind the
  consumer never names, a throw across the border in both directions, `instanceof`, a regular expression in both texts, equal
  string literals in both texts, a getter of the library.
- Each consumer has a copy with a wrong expectation, and that copy fails.
- The image's bytes are the beginning of each linked section after its count.
- A missing key is the refusal `image lacks <key>`, never an abort at run time.
- Programs without an image are byte-identical, except for step 1 of the order above, whose difference is reported.

Quality

- The linker contains no key, no name and no body decoding.
- No global switch as in the prototype. An image is an argument that travels with the input.
- No size grant for the new modules, and `materializePhysicalProgram` does not grow.
- A fresh review agent gets this plan before code, and the diff before `hold` is released.
