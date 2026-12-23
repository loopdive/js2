---
id: 8718
title: "The names a script puts on the global object are data, not code of the kernel"
status: ready
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: m
feasibility: hard
task_type: refactor
area: ir
goal: ir-full-coverage
sprint: current
parent: 8374
related: [8635, 8710]
---

# The global object's names as data

## Problem

A script's `var x` and its functions are properties of the global object. The compiler writes these names into the bodies of the
realm's kernel: `findOwn`, `deleteOwn`, `lookup` and the for-in functions compare a key with each name in turn. So these bodies
differ from program to program, and a program on a compiled library (issue 8710) is refused with
`image holds another body of …`.

Measured on 2026-12-23 on the branch of issue 8710: 16 of 110 test262 files, 3 bodies in most of them, 11 or 12 in a file with
`propertyHelper.js`. Nearly every Temporal test about a property's descriptor includes that file.

Where the names enter: `scriptProperties`, `createdProperties` and `globalEnumeration` in
`src/ir/program/native-realm-requirements.ts`; `partialShape` and `enumeratesStoredKeys` in `native-builtin-functions.ts`.

## Implementation Plan

To be written before code. The direction:

- The kernel reads one table: per name its key, attributes, and how to read, write and delete the value. The program fills the table before
  its first statement. The kernel's bodies then have no name.
- The compiler's direct access to a script variable stays as it is. Only access by a key that is computed goes through the table.
- The comparisons in the bodies are removed, not kept next to the table.

### Acceptance

- The 16 files reach the seal on a library with no differing body.
- No regression in ES5, and none in the time of computed access to the global object.
- `var`, function, `delete`, for-in and `Object.getOwnPropertyDescriptor(this, …)` each have a test on a library and without.
- One mechanism for these names, not two.
