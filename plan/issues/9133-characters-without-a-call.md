---
id: 9133
title: "Each character a loop reads from a string is a call, two kind tests and two tests of the index"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: strings
goal: ir-full-coverage
sprint: current
related: [8010, 8531, 8941]
---

# #9133 — each character a loop reads from a string is a call, two kind tests and two tests of the index

## Problem

Scanners and parsers read their text character by character:

```js
while (at < text.length && text.charCodeAt(at) === 32) at++;
```

On the Prepared path every `text.charCodeAt(at)` is a call of `js.object.string-char-code-at`. The callers know the string as a
string, and make a dynamic value of it for the call. The runtime function finds out again that it is a string. It then tests whether
the string is flat (its characters lie together, unlike those of `a + b`), tests the index against zero and against the length, and
the array access behind that tests it once more. On linear memory the loop also looks at its memory after each pass, since the call
can allocate: it may have to put a joined string together.

## Implementation Plan

- **The runtime function takes the string.** `js.object.string-char-code-at` is `(string, i32) -> f64`, as the one of the ordinary
  pipeline already is, so its builder loses the variant for dynamic values. One unsigned comparison tests the index. A string's units
  all lie in its data, so the read says `inBounds`. The callers (`codeUnitAt` in `string-operands.ts`, `string-method-algorithms.ts`)
  pass the string they have. `forwardBoxedNumbers` also forwards a string through its carrier, as it does numbers (#8010) and booleans
  (#8941).
- **A loop has no call.** New pass `src/ir/passes/read-flat-strings.ts`, in front of `narrowIntegers`: in a loop the call becomes its
  parts. `string-is-flat` is a type test, `string-flatten` runs for a joined string only, and `flat-string-unit` is the load. All
  three are realm functions of a few instructions, which wasm-opt takes over into the loop. Outside of a loop the one call is smaller.
  The load gets a string the pass has tested, so its cast is `proven`: linear memory does not test it again. WasmGC always casts.
- **A loop that only puts strings together does not look at its memory.** A joined string keeps its flat form, so a second call with it
  allocates nothing, and what the first one allocated lives as long as the string. The call in `__str_flatten` says so
  (`keptByArgument`), and `AllocatingCode` leaves it out. A loop that makes the strings allocates anyway and keeps its test. Only
  linear memory asks, which has no UTF-8 strings (those are decoded each time).
- **A string that was joined once answers what it keeps with one call.** `__str_flatten` finds the kept form itself, where it called
  the function that puts strings together for it.
- In the code this touches: one `reserve` for the three copies that reserve a function of `native-source-objects.ts`, whose rows may
  name types of the module now as its helpers could; the rows for units go to `native-string-unit-rows.ts`; and `isLoop` moves to
  `node-questions.ts`, since three passes ask it.

## Acceptance criteria

1. In a loop, `charCodeAt` on a flat string calls nothing.
2. Characters read in and out of loops, with every kind of index, of flat, joined, cut and two-byte strings, are those of the JS engine
   on both backends. So are code points, replacement templates and `split`, which read units through the same function.
3. No program gets slower, and modules do not grow by more than the loads in their loops.
4. Code quality: one builder for the load, one place that decides where a read is spelled out, no second notion of a flat string.

## Result

Measured 2026-12-24 against main 0e45c2630, Node 22, x86-64, after `wasm-opt -O4`, medians of interleaved runs, time after / before:

| Program | linear memory | WasmGC |
|---|---|---|
| six reads of a flat string per pass | 0.46 | 0.70 |
| six reads of a joined string per pass | 0.75 | 0.89 |
| twenty loops of twelve reads of a short joined string | 0.80 | 1.00 |
| counting letters, digits and spaces, JavaScript | 0.95 | 0.57 |
| the same with a parameter typed `string` | 0.84 | 0.96 |

Sixteen everyday programs and the six of the feature benchmark: the sum of the module sizes changes by less than 0.02 % on both
backends, no module by more than 1 %, and the compile time does not change. A module that consists of such loops grows: 240 reads add 5 %
on WasmGC and 9 % on linear memory.

## Limits

- A joined string stays a joined object, so each read of it asks for its kept form with one call.
- The states of a generator or an async function are functions without a loop, so their reads keep the one call.
- Without `wasm-opt` the parts are three calls: loops that do little else take up to 12 % longer on linear memory there.
- What a loop reads through a value of unknown kind still finds its method at run time first.

## Tests

`tests/issue-9133-characters-without-a-call.test.ts`: ten programs on both backends against the JS engine (every kind of index, growing
and changing strings, code points, templates of replacements, `split`, `JSON.rawJSON`), the parts of a read in and out of a loop, which
carriers are forwarded, and that a loop whose calls allocate only what their argument keeps does not look at its memory. One hundred and
six older test files on strings, regular expressions and passes answer as on main.

## Review

A reviewer with fresh context found no wrong answer in 46 programs, no memory that is lost or given back too early, and no way to reach
the load with a joined string or a wrong index. Fixed after it: one program took 25 % longer on WasmGC, because a joined string went
through three calls (it now takes one, see the plan); a condition for UTF-8 storage that could not occur; a comment that promised too
much; two comments in the wrong place or missing; a test title that named more than the test did. Kept: `read-flat-strings.ts` uses the
builders of `src/ir/program`, which the boundary inventory lists as debt. Changes that only cost speed are not all noticed by the tests:
taking `proven` or `inBounds` off the load is one.
