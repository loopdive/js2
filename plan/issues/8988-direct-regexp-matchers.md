---
id: 8988
title: "A RegExp literal runs as a Wasm function of its own"
status: done
created: 2026-12-24
completed: 2026-12-24
priority: high
feasibility: medium
reasoning_effort: high
task_type: performance
area: codegen
language_feature: regexp
goal: standalone-mode
sprint: current
related: [7369, 8584, 8969]
---

# #8988 — A RegExp literal runs as a Wasm function of its own

## Problem

A RegExp literal compiles to a program of three words per step, and `__regex_run` interprets it. Octane's regexp took
339.5 ms per run (V8 about 10 ms); most of that was the interpreter's loop: read three words, branch on the opcode, push
a frame for every choice.

## Implementation Plan

- `src/runtime/wasmgc/values/regexp-direct/` holds pure body builders:
  - `unit-set.ts`: sets of code units as sorted ranges, and the cheapest test of one;
  - `program-flow.ts`: reads a program back into steps, and answers what the matcher may skip: the first units of a
    match, loops over one set, which steps are entered by a jump;
  - `matcher-frame.ts`: the locals of a matcher, the reads of the subject and the backtrack stack;
  - `matcher-steps.ts`: the code of the steps. A choice looks at the next unit before it pushes a frame, a loop over
    one set runs in place;
  - `matcher-body.ts`: the search around them. Captures are locals;
  - `dispatch-body.ts`: the head of `__regex_search`, which calls the function a program names.
- `src/backend/wasmgc/resources/native-regexp-direct.ts` reserves and fills the functions.
- A literal with a function stores `[REGEX_DIRECT_MARKER, index]` as its program and no class table. Every caller of
  `__regex_search` stays as it is.
- The interpreter keeps lookaround, backreferences, Unicode property classes, programs over 400 steps and every RegExp
  made at run time.
- Quality criterion: the pattern compiler and the callers do not change; the functions come from the same program the
  interpreter runs, so there is one compiler of patterns.

Acceptance: the function finds what the interpreter finds, captures included.

## Result

Node 22.24, 2026-12-24, shared cloud machine with four cores.

- Octane regexp: 339.5 ms to 89 ms per run.
- Its module grows from 3.64 to 4.43 MB, about 3 kB per pattern.
- 135,000 searches with random patterns and subjects: no difference to the interpreter. A seeded sample of them is
  `tests/issue-8988-direct-regexp-matchers.test.ts`.
- The interpreter gives up after a number of steps. The function has the same limit for the ways it takes back and the
  units its loops take in place, which are never more, so it answers wherever the interpreter does.

- 2026-12-25: the table of literals has one row per pattern and set of flags. `/abc/ig` beside `/abc/gi` made two functions
  with one key, which did not compile (found by the merge queue).
- On main with PR 8393, Octane's regexp goes from 301 to 89 ms and its module from 2.33 to 2.53 MB.
- A repeated group name (`(?<y>a)|(?<y>b)`) has a group of its own behind the pattern's, so the function hands back every
  slot. The rows of `tests/issue-8847.test.ts` that show it need Node 24.

- Issue 9140 landed first: a search that exhausts its step budget goes on with a linear search. The function of a pattern
  that may need it answers `REGEXP_RUN_BUDGET_EXHAUSTED` there, the literal keeps the program behind the marker and
  number, and `__regex_resume_linear` starts the linear search with it. Other literals store the two words only.

## Known gap, older than this change

Both engines accept an empty pass of `?` and `{n,m}` whose body can be empty, where §22.2.2.3.1 step 2.b refuses it:
`/(\W??)?\B/`. The pattern compiler emits its progress check only for `*` and `+`.
