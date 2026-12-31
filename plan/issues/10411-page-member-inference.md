---
id: 10411
title: "Avoid inferring a file's types to ask for unsupported page index signatures"
status: done
sprint: current
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
language_feature: DOM
goal: npm-library-support
related: [9553, 10009, 10225]
files:
  - src/ir-option/page-names.ts
  - src/ir-option/page-program.ts
  - tests/issue-10411-page-member-inference.test.ts
---

## Problem

The jsdom 30.0.1 compile profile from 2026-12-28 attributes 13,077 of
102,635 samples to `knownTypesOf` below `pageUse` → `namesEntry`.
Looking for an indexed DOM member can start inference over a whole
file. The compiler's own type objects always return `undefined` for
`getStringIndexType()`. The profile covers an earlier partial build.
It gives no estimate of the time the change will save.

## Implementation Plan

- On `1f69e085`, count and time `findTypes` calls during `pageUse` on
  jsdom's generated `CSSStyleProperties.js` alongside a dynamic read
  from `document`. Compare the same inputs on the candidate.
- In `src/ir-option/page-program.ts`, separate queries for interface
  information that only the TypeScript checker supplies from name
  resolution and dynamic reads. Reuse the existing checker contract.
  Keep one traversal and avoid extra source scans or package checks.
- Check the class search as well. A trial that skipped only the
  string index test still started inference through `extendsPageClass`
  on `globalObject.CSSStyleDeclaration`. Use the existing name resolver
  for DOM declarations and keep the flow checker for dynamic reads.
- In `src/ir-option/page-names.ts`, reject a string literal key before
  asking about its receiver. Reuse its member-access predicate for the
  index check. Verify the number of files inferred when helpers come
  first, with both a named property and a literal index.
- In `tests/issue-10411-page-member-inference.test.ts`, verify the
  compiler skips needless file analysis, still checks computed reads,
  and preserves indexed DOM entries with the TypeScript checker.
  Compare the selected members, warnings and generated page library
  across both versions. Run the focused page suites.

## Implementation Summary

`pageUse` now separates declaration lookups from questions about values.
With js2's own checker, identified by its `OpenMembers.leavesMemberOpen`
operation, it uses the existing `ast.names` binder for page classes and
realm members. It skips the string index query. The TypeScript checker
still answers all three questions. Both keep the original checker for
`runTimeNames`, including the types of computed keys and their receivers.
Literal keys skip the receiver query because the name is already known.
No extra AST traversal or cache is needed.

## Measurements

On 2026-12-28 each version ran once in a fresh Node 25.9.0 process with
the same inputs on a machine shared with other jobs. The entry
imported a file exporting `function read(k) { return document[k] }` and
then jsdom 30.0.1's unchanged `lib/generated/idl/CSSStyleProperties.js`
(2,365,036 bytes). The probe supplied both sources to `analyzeMultiSource`
with `allowJs`, `skipSemanticDiagnostics` and the real `declaredFlow` and
`foundTypes` callback. Timing starts after obtaining the checker and
ends when `pageUse(ast, false)` returns.

| Version | Time in pageUse | Files passed to findTypes | Time in findTypes for CSSStyleProperties |
| --- | ---: | ---: | ---: |
| 1f69e085 | 63,189.59 ms | 2 | 62,988.10 ms |
| Index check alone | 109,290.04 ms | 2 | 108,906.09 ms |
| Index check and declaration resolution | 378.67 ms | 1 | No call |
| Including the literal-key check | 96.81 ms | 1 | No call |

Load varied substantially. The reproducible difference is the missing
analysis of the generated file. All four kept the analysis of the
computed read, the same 522 members, the same selected library parts
and no warnings. The 28,478-byte page library had the same SHA-256
in all four runs. This isolates page selection from dependency resolution,
parsing, code generation and execution of the full jsdom package.

Order matters. In this comparison `document[k]` had already selected
support for run-time names when the generated file was visited. Before
that selection, `runTimeNames` can still request the type of the receiver
of an element access or a reflective call. The reverse-order control
puts a helper with dot accesses and a class extending a member of its
argument before `document[k]`. With `this.customValue`, the callback
count fell from two to one. With `this["customValue"]`, skipping the
receiver query for literal keys was also necessary to reduce the count
from two to one. Selection, warnings and library text matched the base
for each form.

An additional comparison of 22 small programs with each checker matched
the base in all 44 cases, including class and static member selection,
warning locations and library text. Cases included shadowed and inherited
bindings, accessors, class aliases, computed reads and `dataset` keys.

The two checkers can already differ. In the control with
`class X extends window.HTMLElement {}` and `window.Node.ELEMENT_NODE`, TypeScript
selected both the subclass support and the static member. js2 selected
neither on both revisions. Both checkers selected them for the direct
names and the `globalThis` versions.

## Scoped checks

- The [new suite](../../tests/issue-10411-page-member-inference.test.ts)
  passed 8/8. Its file-count assertion failed on the base, and the
  extended class example also failed with only the index check skipped.
- The project TypeScript 7 typecheck passed. Prettier and Biome lint
  passed for all three changed TypeScript files.
- The first single-worker Vitest run reported 20 passing tests out of
  20 selected from the dynamic-name, page-global and own-object suites
  (85 unselected). It exited 1 after two worker `onTaskUpdate` timeouts.
  The same 20 passed with exit 0 on retry with a local setup hook giving
  Vitest 100 ms before and after each test to report results. All timeouts
  and error checks stayed enabled. The new suite used the default setup.
  After the literal-key change, 23 tests from these three suites passed
  with one worker and the default setup (82 unselected).
- With the index and declaration changes, before the final literal-key
  check, the full jsdom 30.0.1 package still timed out in the unchanged
  catalog harness after 900,617 ms. There was no Wasm binary to validate
  or run. The isolated timings above cannot establish a full package
  speedup. Test262 was not run locally.
