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

Second version, 2026-12-22, after a review by a fresh agent (first version: not ready). Its findings are answered at the end.

Base: PR 8560 (8584, keys from content) and PR 8570 (8606, record of facts, on PR 8536). Issue 8509 is not a condition: until
its shared operations exist, a consumer writes such an operation in place, as every program does today.

### Work before the link, one issue and one PR each

Each is useful to ordinary programs or changes no output, and none leaves an export without a user. State 2026-12-23: a is
issue 8640 (PR 8595), b issue 8646 (PR 8607), c issue 8652 (PR 8615), d issue 8670 (PR 8627).

| | Work | Why the link needs it |
|---|---|---|
| a | A regular expression literal is identified by pattern and flags, not by its number in the program | A consumer's literal 0 would be the image's literal 0: a wrong expression without a word |
| b | A dispatcher arm tests the wrapper type of a closure, not its capture struct (`native-invocation.ts`, `allocationTypeIdx: row.shape.type.typeIndex`) | An arm in the image can then serve closures of a consumer. Ordinary programs get fewer arms. |
| c | `new` on a Proxy without a `construct` trap, which aborts where `observesNewTarget` is set. `catches` needs nothing: what it refuses is a named compile error, and test262 files compile with it already. | Both facts are always set in an image |
| d | What the realm holds becomes one input record of `native-realm-requirements.ts`; today it is derived from the uses in the program's IR (`heldFamilies`, `calculate`). Byte-identical. | An image holds more than its text uses, and a consumer's realm is the image's |

### The link, this issue

**What an image holds** is given by the generator, never derived from the library or from tests:

- every family, intrinsic and object feature of (d), taken from the closed types that name them, so that a new one does not
  compile until someone decides;
- dispatchers for every arity up to 15, and arms for the reserved wrapper signatures (8374, "Storage and cache");
- the complete list of shared operations of issue 8509, once it exists;
- the value resources (numbers, Booleans, strings, BigInts, dynamic values). `planNativeStringValuePhysical` selects them from
  the program's demands, not from the realm of (d), so the generator states them too;
- calls of accessors, and with them the method dispatchers: a program without an accessor and without an array whose `length`
  it writes has none, and its realm then holds `unreachable` in their place. Also the RegExp carrier and extensible object
  layouts without a literal in the library, and the reviver call of `JSON.parse` (issue 8670, "Not covered");
- `costs` of the facts record. Of `held`, not `regexpUnbuiltMatchParts` and `namesSymbol`: there a consumer answers for
  itself, so the two leave `held`.

**A missing key is a named compile error**, `image lacks <key>`: never an abort at run time, never another result. A closure
of a signature without an arm and a realm part the image lacks are such keys. The sample counts the files that hit it.

**The ledger** (`src/wasm/physical/module-reservations.ts`) opened on an image:

- It starts with the image's records as a prefix: types with their definitions, functions, globals and tags with name, type and
  a mark `held`, without bodies. Positions, handles and type lookups then work unchanged, because they count array entries.
- The cache of `internFunctionType` is seeded from the image's function types.
- Reserving a held key returns the token of the prefix after a comparison of the descriptor. A difference is the error
  `image holds another <key>`. Names are not compared: some contain a number of the program, for example
  `__regexp_prog_0`, and an image has no name section.
- **A held token counts as completed, and a fill of it is dropped.** There are more than 200 fill calls in over 50 files, so
  this is decided in the ledger and not at the producers. Checks that compare bodies ask the ledger whether the token is held.
  What a fill returns besides the body moves to the reservation. Skipping whole packs to save time comes later, by measurement.
- The audits compare the prefix with what was loaded. The partition of `module.functions` in `program-consumer.ts` gets the
  class `held`.

**Output:**

- The internal finalizer (`finalizeInternalGcProgram`, called in `src/compiler.ts`) adds and rewrites functions, types and
  globals. It is off for an image and for a consumer, on one explicit path.
- The stored descriptors are those after `widenNonDefaultableTypes`, the last change of types before encoding.
- The encoder writes the entries from the end of the prefix on. The linker puts the image's bytes before them.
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
| `src/compiler/program-image.ts` (new) | Text in, image out; image and consumer in, module out. Owns the facts in the opaque part. |
| `src/compiler/ir-program-presentation.ts` | The census joins held resources to the image instead of a receipt |
| `src/ir/prepared-program/program-consumer.ts` | Takes the image. The reservation of the foundation moves out of `materializePhysicalProgram`, so that it does not grow. |
| `scripts/compiler-boundaries.json` | Row for `src/wasm/image` |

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
  - two different regular expressions, each the first of its text, and equal string literals.
- Each consumer has a copy with a wrong expectation, and that copy fails.
- One program for each refusal: missing key, other descriptor under the same key, import the image lacks, unreserved signature,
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
