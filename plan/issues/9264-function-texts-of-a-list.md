---
id: 9264
title: "Prepared path: Function texts made from the rows of a list, as the tests that look up every built-in do"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: [9230]
related: [8907, 8136, 8373, 9187, 9210]
---

# Function texts made from the rows of a list

## Problem

Test262's `wellKnownIntrinsicObjects.js` holds 87 rows `{ name, source }` and runs
`new Function("return " + row.source)()` for each. Ten files include it. The Prepared path saw no text there and ended
the program at run time. Behind that stood four more causes, each measured on the harness file (2026-12-25, head
220277def):

1. A function declaration that returns an object of the realm (`function f() { return Map; }`) refused the program.
2. Each nested `a ? b : c` doubled the time from-ast needed: 14 rows compiled in 18 s, 20 rows not in 60 s. A chain of
   conditionals in any program has this cost.
3. A read of a later ECMA-402 service (`Intl.PluralRules`) ended the program instead of answering `undefined`.
4. One row's text is `return Temporal`, which joined the whole Temporal library to the program (2.1 MB instead of
   1.2 MB, 69 s instead of 31 s).

## Implementation Plan

Target structure: no new mechanism, each cause where its question is answered today.

- `src/ir/eval/known-function-texts.ts`: a candidate text comes from the calls of the function around the site (as
  before) or from the constant members of the file's object literals. Both are one kind of answer, "what an expression
  holds in one run" (`KnownStrings`), which `constantStringValue` asks for every leaf it cannot read. `literalEvalSite`
  loses a parameter nobody passed.
- `src/ir/eval/converted-function-call.ts`: the known texts become statements, not a nested conditional.
- `src/ir/eval/function-constructor-calls.ts`: a variable named `GeneratorFunction` holds it, as far as a guess goes.
- `src/ir/dynamic/source-dynamic-provenance.ts`: a global that holds an object may carry the dynamic value.
- `src/ir/analysis/carrier-expression.ts`: the walk asks for each conditional once (`remembered`).
- `src/shared/contracts/intl-services.ts`: `INTL_KEYS`, a second hand-written table, goes. The namespace's keys are the
  names of `INTL_SERVICES`, so a service added there appears by itself.
- `src/ir/realm-library/demand.ts`: for a library marked large (Temporal), a text the program composes names nothing, by
  the rule that holds for a computed key already, nor does a member the program only adds to a text. `this instanceof C`
  hands no key to anything.

Quality criterion: no second table, no copy of the text comparison, no site-specific case for the harness file.

## Result

- `harness/wellKnownIntrinsicObjects.js`, `language/expressions/async-arrow-function/prototype.js` and
  `is-a-constructor.js` of GeneratorFunction, AsyncFunction and AsyncGeneratorFunction give the right answer. The test
  worker has 512 MB: the compile fits there only together with 9187 and 9210 (PRs open on 2026-12-25), measured on a
  local merge of both: five files pass, 28 to 45 s each with two at once.
- Of 158 files around `eval`, `Function` and its siblings none is lost; the four files that name Temporal as data pass.
  805 programs of the byte-identity corpus keep their bytes.

## Limits

- `Function/prototype/{arguments,caller}/prop-desc.js` and `Function/prototype/toString/built-in-function-object.js`
  need more than 512 MB even with 9187 and 9210. `Iterator/zip*/result-is-iterator.js` wait for `Iterator.zip` (9054).
- A program that uses a missing Intl service now gets a TypeError it can catch, where it stopped before. The list of all
  keys of `Intl` still stops.
- A program whose only mention of `Temporal` is in a text it composes sees a realm without it, as one that computes the
  key does. So does one that adds a member `"Temporal"` to a text and also reads it without its name
  (`Object.values(row)`).
- More than 16 texts at a site are taken only while all `Function` sites of the file have at most 128 together.
- A number in a member (`{ source: 5 }`) is no candidate: the program stops at that row, as before.
