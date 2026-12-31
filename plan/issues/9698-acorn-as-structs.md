---
id: 9698
title: "Acorn's parser and tokens are structs in the unchanged source"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: l
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [8948, 9117, 9512, 9943, 10022, 10037, 10134, 10577]
---

# #9698 — Acorn's parser and tokens are structs in the unchanged source

## Problem

The object flow (#8944) and the structs for sealed constructors (#8948) serve programs such as Octane's. In Acorn as it is
published, `Parser`, `Position`, `TokContext` and four other constructors stayed general objects, so `this.pos` was a
lookup in a table. Each of these was enough to give a constructor up:

| What Acorn does | What the analysis said |
| --- | --- |
| `Object.defineProperties(Parser.prototype, prototypeAccessors)` | an accessor can come at any time |
| `keywords[word]`, while an error message elsewhere is `"constructor"` | `this.type` can be `Object` |
| `if (startPos) this.pos = startPos`, where nobody passes `startPos` | `this.pos` can be `undefined` |
| an audit of `Object` that ends without a proof (#10577) | every computed key can be `constructor` |

## Measured

Best time to parse the 230 KB of the benchmark, V8's own time is about 9.5 ms on this machine (Node 25, four to nine
processes per build in turn, wasm-opt as published):

| | PR 10452, 81238f344 | with this change | |
| --- | --- | --- | --- |
| linear memory | 17.3 ms, 1.99 MB | 13.3 ms, 1.49 MB | 23 % faster |
| WasmGC | 20.6 ms, 2.24 MB | 14.6 ms, 1.91 MB | 29 % faster |

The lanes of the benchmark page on the same machine, measured as the page does (medians of three processes with 60 parses
each, trained on esbuild and Axios), as a share of V8's speed. V8 takes 9.4 ms there:

| | main, 197d93b84a | with this change |
| --- | --- | --- |
| native | 0.68 | 0.81 |
| native, trained | 0.98 | 1.18 |
| linear memory, Node.js | 0.48 | 0.66 |
| linear memory, Node.js, trained | 0.75 | 0.87 |
| WasmGC, Node.js | 0.45 | 0.60 |
| WasmGC, Node.js, trained | 0.56 | 0.72 |

The training for the page counted dynamic calls and stopped where it found none. Now Acorn has none, and the training
goes on with an empty list.

Each step left out alone, medians against the whole (14.1 and 14.9 ms, before the last merges):

| Step | linear | WasmGC |
| --- | --- | --- |
| the scans of words, blanks and texts in a tight loop | +2.4 | +2.4 |
| the entries of `this.options` kept in the struct | +1.0 | +0.9 |
| `new Node(…)` runs its code directly | +0.5 | +0.6 |
| the position of a field where most records agree | +0.4 | +0.3 |
| `pattern.test(word)` without the check of the protocol | +0.2 | +0.2 |

## Implementation Plan

**What the analysis knows (`src/ir/analysis/object-flow/`)**

- An accessor that the start-up code certainly defines before any instance exists is part of the prototype, unless a later
  definition can change it or take it away. `Object.defineProperty` came with #9702; `Object.defineProperties` and
  `Object.create`, whose descriptors can be a table that later statements fill, use the same moment (`momentOf`).
- `leading-keys.ts` (new; the rule was split over `keys.ts` and `program-flow.ts`): the texts `"constructor"` and
  `"__proto__"` have a type of their own beside `"string"`, which goes where the text goes. A computed key reaches
  `Object.prototype.constructor` only where its type says so. Before, one such text anywhere in the program gave it to
  every key. A text that has more around the name and one that is a piece of it have a type, too: a sum or a template of
  them can be the name again, and where another function of the language makes a text of one, every key can be the name
  from then on, as before. The types do not leave the analysis (`KnownTypes` strips them). An analysis that may not follow
  exact keys any more (`CallLimit`) gives the name to every key at once and is the old one.
- What this does not see, where the program also has the whole text and main therefore gave the name to every key: the
  name in a text that comes from outside or is converted there, in one that is put together from single characters or
  character codes, in one that is cut out of a text with blanks (`"a constructor".slice(2)`), and in one whose characters
  are replaced, decoded or turned round (`"c0nstruct0r".replaceAll("0", "o")`, `decodeURIComponent("%63onstructor")`). The
  first is what a parser needs. A text that has the characters in order with others between them (`"con-structor"`) counts
  as one with more around the name. Where the program does not have the whole text, main does not follow these either (#9943); the names of
  functions and the sources of patterns are new. `tests/issue-9698-leading-texts.test.ts` lists both kinds.
- `tested-values.ts`: code behind a condition that nothing passes adds nothing.
- `whole-program.ts`: where the audit of `Object`'s statics (#10577) finds no proof, the program counts as one that has the
  whole text, so the types follow its pieces too. Every key counted as `constructor` then, in Acorn from the first finding.

**What the lowering does with it (`src/ir/classes/`, `src/ir/strings/`)**

- `known-callees.ts` (new): the questions about a callee that several lowerings ask.
- `calls-with-self.ts` (new): `f.call(self, …)` of a function of the program calls it.
- A function runs directly although it has a name of its own that it does not use.
- `general-constructions.ts` (new): `new F(…)` runs F's code directly on a general object with F's prototype.
- `typed-scan.ts` (new): the loops that `ascii-prefix-loop.ts` recognises, for a receiver that is a struct, as a loop over
  the characters in place. The facts replace the checks that the general scans make when they run. A call of the runtime
  for this took 50 ns per word of one letter, main 35 and the loop 30 (ten letters: 63, 110, 42): the call answered the
  position and whether the scan is done in one number, so the next scan waited for the last character of this one.
- `a[a.length - n]` reads the last elements without looking for the array twice.
- `switch` over instances compares references.

**What the WasmGC passes do (`src/backend/wasmgc/program/`)**

- `kept-field-entries.ts` with `kept-field-bodies.ts` (new): a struct that holds a general object keeps the entries of it
  that are read often. Only the structs of the program's classes do (`property-slots.ts`): the entry of a property table
  can hold such an object too, but later passes still make entries, with the fields that they have without this.
- `receiver-layout.ts`: the pass also runs where few methods read general objects through `this`, but the program has many
  such reads elsewhere. The records' memory of a prototype chain without setters comes from this pass.
- `compact-record-sites.ts`: finds the constructor of a record behind the direct construction.

Acceptance:

1. Acorn's syntax tree has the same hash as in V8, on both backends, and the times above.
2. `tests/issue-9698-*.test.ts` compare programs with the JS engine: accessors on prototypes, the texts, `call`, scans,
   constructions, kept entries, patterns. The programs also change what the facts rely on. `issue-9698-shortcuts.test.ts`
  and the scan test fail where a program no longer gets its short code.
3. Octane and the packages of the npm corpus answer as before and are not slower.
4. Quality: one question per fact (`KnownCallees`, `LeadingKeys`), the scans share `ascii-prefix-loop.ts` with the general
   ones, `from-ast.ts` gets shorter.
