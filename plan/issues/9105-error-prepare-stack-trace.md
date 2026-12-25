---
id: 9105
title: "Prepared IR path: Error.prepareStackTrace forms an error's stack"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8686, 8827, 8927]
assignee: "ttraenkler/npm-corpus"
---

# `Error.prepareStackTrace`

react-dom reads, sets and restores V8's hook around one read of `error.stack`:

```js
var previous = Error.prepareStackTrace;
Error.prepareStackTrace = prepareStackTrace;
var stack = error.stack;
Error.prepareStackTrace = previous;
```

The read of the unset hook refused or ended the program (measured with react-dom, 2026-12-24). depd (express) and
callsites do the same.

V8's Error has no such property: a fresh realm lists `length, name, prototype, captureStackTrace, stackTraceLimit`. Node
adds a function of its own to its main realm, so `typeof Error.prepareStackTrace` is `"function"` there and
`"undefined"` in Chrome, in a fresh realm and here.

## Implementation Plan

- `src/ir/program/native-realm-requirements.ts`: a program that spells the hook (`preparesStackTrace`) lacks no key of V8's
  Error. One that does not still aborts where a computed key is the hook's: a write there would have to change
  later reads of `stack`. So does a read through a bound function of an Error constructor, which has
  Function.prototype as its [[Prototype]] here (#8133).
- `src/ir/program/dynamic-error-stack.ts`: `stackOf` is the value of `stack` for the getter and for
  `Error.captureStackTrace`. Where the program names the hook, it calls the function set on Error with the object and an
  empty list of frames (the realm records none, #8686). V8 forms a stack once and answers its default text to a read
  inside the hook, so an extensible object holds first the header line, then the hook's value, as its own hidden property.
- `src/ir/objects/source-plain-objects.ts`: the names whose functions the realm runs for a `stack` are one set,
  `ERROR_FUNCTION_NAMES`, instead of two comparisons in two files.

Acceptance: `tests/issue-9105-error-prepare-stack-trace.test.ts` agrees with Node in a fresh realm; a program that does not
name the hook compiles to the same bytes.

## Result

As planned. Differences from V8 that stay:

- the frame list is empty;
- `captureStackTrace` calls the hook at the call, not at the first read of `stack`;
- an object that is not extensible calls the hook at every read, also at one inside the hook, which then never ends;
- a text read before the program sets the hook is not kept;
- a hook that reads the `stack` of another new error calls itself (V8 answers the default text);
- after a hook threw, a second read answers the header line (V8 calls the hook again).

Two stale rows of the touched test files are corrected: the write through the global object (`issue-7354-g1`) refuses with
another name, and Node 22 lacks more of %IteratorPrototype%'s keys (`issue-8804`).

Found beside it, on main too: `typeof x === "abc"` with a text that no `typeof` answers fails the build ("runtime
support: invalid support schema or batch population").
