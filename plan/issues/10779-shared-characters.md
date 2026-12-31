---
id: 10779
title: "Each character that a tokenizer cuts out of its source is a new text"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
feasibility: easy
reasoning_effort: medium
task_type: performance
area: runtime
goal: performance
related: [10168, 8493, 10737]
---

# One text for each ASCII character

## Problem

`source.slice(start, end)`, `text[i]`, `charAt` and their like make a new string each time, a view of the text it comes
from. A tokenizer cuts out the same few characters again and again: about half of the 28,600 tokens of the small parser
of the comparison with Rust and Bun are `(`, `;`, `=` and so on. Each costs an object, each comparison of two of them
looks into the source text again, and each use as a key computes its hash again.

Measured 2026-12-31 (native, clang 18, Linux x64): the parser takes 2.30 ms, and 1.80 ms with the token texts taken from a
list written by hand. Whole numbers instead of doubles for its positions, the first suspicion, gain nothing.

## Implementation Plan

All of these reach one function, `js.object.string-substring`, so one place is enough on both backends.

- `runtime/wasmgc/values/shared-characters.ts` (new): the table of 128 strings, empty at first, and the function that gives
  the text of one unit, for ASCII out of the table. The string has a unit of its own, so it does not keep the source text
  in memory, and it has a place for its hash.
- `backend/wasmgc/resources/native-shared-characters.ts` (new): reserves and fills both, like the tables of
  `native-string-case.ts`.
- `string-substring-body.ts`: a cut of length one gets its string there.

Acceptance: the same answers as Node on both backends at the edges of ASCII, as keys, and joined again; no slower cut of
other lengths in native programs; at most a few hundred bytes more, and none where a program has no function that cuts.

Quality criterion: no second function that cuts texts. The body's optional carrier type goes, which its only caller always
gave.

## Result

Measured 2026-12-31 against main at 383d9596e5 with #10751, native, smallest of four (parser) and six runs in turn:

| Program | Before | After |
| --- | --- | --- |
| Small parser | 2.15 ms | 1.95 ms |
| `counts[text[i]]++`, for each character | 41.3 ns | 25.0 ns |
| the same with a Map | 79.6 ns | 54.2 ns |
| `text[i] === "("` | 11.7 ns | 11.9 ns |
| `text.charAt(i) === "("` | 7.2 ns | 7.0 ns |
| `text.slice(i, i + 2)` | 10.2 ns | 10.0 ns |
| `result += text[i]` | 13.1 ns | 12.8 ns |

The rest of the 0.5 ms is the call of `slice` itself.

**What gets slower.** The same modules in V8 (Node 25), for cuts of more than one character:

| Cut | WasmGC before | after | Linear before | after |
| --- | --- | --- | --- | --- |
| `s.slice(j, j + 2) === "=c"` | 9.8 ns | 8.4 ns | 7.7 ns | 9.0 ns |
| `s.slice(j, j + 9) === "b=cdefghi"` | 9.8 ns | 9.9 ns | 7.8 ns | 9.1 ns |
| `s.slice(j, j + 9)` stored | 8.9 ns | 8.9 ns | 9.5 ns | 9.5 ns |
| `s.slice(j, j + 3).length` | 2.5 ns | 6.3 ns | 5.0 ns | 5.7 ns |

A text that is dropped at once could be left out altogether while it was always new. It can be a shared one now.
`check:speed` shows no loss for Octane and Acorn on either backend.

`tests/issue-10779-shared-characters.test.ts` runs seven programs on both backends against Node. 40 random programs about
cut texts gave Node's output on both as well.

### Review

An adversarial review by an agent with fresh context found no wrong output. Its findings:

| Finding | Answer |
| --- | --- |
| longer cuts got slower in V8, up to 1.6 ns with a comparison | the unit is read in the function of its own now; what is left stands above |
| a linear module that begins with its start already done grew by 9 to 11 % | the table has the role `cache`: 0.4 % |
| programs that cut no text change if they hold the function that cuts | the plan says so now; 230 to 430 bytes |
| the peak of memory can rise from 1.1 to 3.1 MB in a loop that meets new characters now and then | stays, as it is bounded by the 128 texts |
| the global was nullable and mutable | neither |
| the body can still do without the table | stays: the cursor's own helper (`servedAs`) is reserved without the row that has it |
| three tables of texts are declared apart | stays: that of `native-number-format.ts` is a declaration of another kind |

### Line budget of the layer (#10761)

The change adds 111 code lines to the built-ins layer and takes 122 out of it, all in code that cuts, searches or compares
texts or that this change had to pass through. The modules of six programs on both backends are the same bytes as before
this part.

- `native-source-object-parts.ts` (new) lists the five parts that only some programs ask for (JSON parser, JSON writer,
  case tables, shared characters, numbers with a state), each with its functions, types, globals and fill.
  `native-source-objects.ts` named each of them in seven places.
- `textRow` is the one form of the rows that need the layout of the strings and the function that flattens one.
- `string-equality-body.ts` and `string-compare-body.ts` use the idioms of `emit-idioms.ts`. The two searches lost a
  parameter that was the same in every call.

It came after the review.
