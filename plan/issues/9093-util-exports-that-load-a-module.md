---
id: 9093
title: "util.parseArgs, TextEncoder, TextDecoder, MIMEType and diff, and printing an object without a prototype"
status: done
assignee: ttraenkler/claude-node-path
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: feature
area: tooling
language_feature: node-builtins
goal: node-compatibility
sprint: current
parent: 9038
related: [8802, 9040, 9087]
---

# #9093 — Exports of Node's modules that load another module

## Problem

- `util` defines `parseArgs`, `TextEncoder`, `TextDecoder`, `MIMEType`, `MIMEParams` and `diff` with
  `defineLazyProperties`: the module behind each loads at its first use. A js2 program held only the modules that load at the
  start, so each of the six threw.
- `util.inspect(Object.create(null))`, and with it `console.log` of such an object, threw: the binding `util` had no
  `getConstructorName`.

## Implementation Plan

- `lib-source.mts` reads the lazy exports of a file. `program.mts` adds the module of one where the program's own text has
  that name and js2 has all that the module needs, so other programs do not grow, and there is no list to keep by hand.
- `programFiles` applies that, and `FIRST_USE`, to the added modules too.
- `encoding_binding`: `encodeUtf8String`, `encodeInto`, `decodeUTF8`, over the binding `buffer`.
- `util.getConstructorName`: from the internal slots of the value.

**Not included, throws by name:** `Blob` and `File` of `buffer`; UTF-16BE, the multi-byte encodings and `fatal` for UTF-16,
which Node leaves to ICU; `util.parseArgs()` without `args`, which reads the command line (#9038).

**Known difference:** V8 remembers the class of an object whose prototype was taken away. js2 answers `Object`, and
`Function` for an async or generator function.

## Measured

2026-12-24. A sample program over all six exports prints what Node 24.24.0 prints, when Node runs it over js2's bindings.
Nine of Node's thirteen own test files for `TextEncoder`, `TextDecoder` and `MIMEType` pass that way; the other four ask for
UTF-16BE or `fatal` UTF-16. Programs that name none of the six hold the same modules as before.

## Acceptance criteria

- `tests/issue-8802-node-lib-modules.test.ts` compares `encoding_binding` with `TextEncoder` and `TextDecoder` of the Node
  that runs it, over every cut of its samples, and checks the names and the modules held.
- Quality: the modules come from Node's source, not from a table.
