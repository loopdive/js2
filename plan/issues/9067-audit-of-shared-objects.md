---
id: 9067
title: "Audit: what a JavaScript file can change of what it did not make"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: m
feasibility: hard
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8869, 8944, 8986, 8906]
---

# Which files leave the language and the global object alone

## Problem

A program that uses an npm package shares everything with it: one global object, one `Array.prototype`. To keep the
parts of a program apart, js2 has to know which of them change what they share. Nothing in the compiler answers that.

## Implementation Plan

**Base.** The object flow (8869, 8944) already follows every value of a file to every place it can reach, with a model
of the built-in functions. It takes some things for granted because honest code does not care, such as that a key
which is not spelled is never `__proto__`.

**Structure.** `knownTypes` takes an optional `Audit`. Without one nothing changes.

| Module | Concern |
| --- | --- |
| `object-flow/audit.ts` | What is a finding, and where an unknown value comes from |
| `object-flow/conditions.ts` | Branches that types decide, on the shared `typeofComparison` |
| `object-flow/built-ins/any-function.ts` | One effect for "some function of this object", for `x[k](…)` |
| `object-flow/built-ins/runs.ts` | Built-in functions that call each other, moved out of `built-ins.ts` |
| `scripts/npm-globals/link.mts` | A package and all it loads as one file |
| `scripts/npm-globals/check.mts` | The audit of one package |
| `scripts/npm-globals/observe.mjs` | What Node sees change when a file runs, to test the audit against |

**With an audit:**

- An unknown value has a provenance: given by the caller, from the host, reached through a prototype or an unspelled
  key, or made by code from a text. A join keeps the worst.
- An unspelled key also finds the prototype, the constructor and every built-in function of the object.
- `this` of a sloppy function called without one is the global object, which is an object like any other.
- Every store, definition, deletion, freeze and change of prototype reports what it can hit.

**Findings:** `change` (of a shared object), `code` (runs a text), `pass` (hands such an object to a function that is not
known), and `use` (a global name or a module, which is no problem by itself). A file without the first three is proven
clean.

**Guarded keys.** `new Audit(true)` counts on a guard at run time: a key that is not spelled finds only what the program
or its caller has stored. It shows what that guard would be worth. The guard itself is not built.

**Assumptions of the proof:**

- The program does not hand a prototype, or a class of the language, to the file as an argument.
- Constructors run with `new`, and methods on objects of their class.
- What a function of the host returns is no object that the language shares.
- It is about changes: not about reading data, running forever, or what a file does with the network or the disk. For
  those, `use` lists what the file asks for.
- esbuild puts the files together correctly.

**Acceptance:**

- [x] Each of about 200 small programs that changes a shared object or runs a text is reported
- [x] Programs that only change their own objects are clean
- [x] No package of the npm corpus is proven clean where Node sees a change
- [x] The tests of 8869 and 8944 pass unchanged
- [x] Quality: one recognizer for `typeof` tests, one runner for nested built-ins, no second model of the language

## Result

The npm corpus (134 packages) was the measure of precision. A nested built-in is now remembered for each place that
calls it, and not until anything at all has changed: files on which the analysis did not end within minutes now take
seconds.

What stays open: `with`, direct `eval` and `caller` make a file dynamic, and such a file is reported. A value that comes
back from `x.constructor` is not told apart by class, so number libraries that call `new this.constructor()` are
reported. A change that the file takes back at once is reported too.
