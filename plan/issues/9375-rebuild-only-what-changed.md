---
id: 9375
title: "Rebuild only what changed: the same bytes as a fresh build, after an edit"
status: in-progress
sprint: Backlog
created: 2026-12-25
updated: 2026-12-26
priority: high
horizon: xl
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [9188, 9376, 8538, 9783]
assignee: "ttraenkler/claude-incremental-rebuild"
---

# #9375 — Rebuild only what changed

Request (project lead, 2026-12-25): after an edit, redo the changed functions
and what depends on them, and nothing else. A rebuild gives the same bytes as a
fresh build.

**Resumed on 2026-12-26 (project lead): "Do the whole program steps".** The work had stopped that day, because storing
finished Wasm code saves under 1 s of 33. The next section has the numbers. What costs the time is the whole-program
steps, and they are what is reworked now.

## Plan: whole-program steps that redo only what changed

A function that an edit does not reach stays **the same object** through every step. Then an answer about it can be kept
beside it, together with the facts about others that it was made from, and is taken again when those facts are the same.
A step whose result is equal to last time gives back last time's object, so the next step sees no change either.

First for a compiler that keeps running between builds; a new process comes later.

1. #9783: the final passes keep the code they do not change.
2. #9807: the final passes know what each function contains and skip those that hold nothing for them. The first idea,
   changed code kept per pass, would gain little for its risk; that file says why.
3. The middle end does the same. Kind tests, folding, narrowing and unrolling become one stage.
4. Source to IR, acceptance and emission do the same.

Estimate, not measured: 10 to 13 s instead of 33 for a rebuild of Acorn after a small edit. An edit that shifts running
numbers (a new function, type or text) gains less at first. Every step is measured on its own before the next one starts.

## Measured: finished Wasm code is not what costs the time

2026-12-26, main `c1943e2d2`, Acorn in one file, second build in one warm
process, target `standalone`, no wasm-opt, 4 cores, about 33 s.

- Turning all functions into Wasm (step 5) takes 1.2 s. Answering from a store
  still has to make the question (0.2 s), read the answer (0.1 s) and ask for
  today's numbers, 81,000 different ones. The gain is under 1 s.
- The rest, sampled, without garbage collection: analysis 2.5 s, source to IR
  6.0, middle end 8.6, acceptance 2.5, emission 1.9, final passes 7.0. Garbage
  collection takes 8.2 s. Most of it is spent on walks over the whole program.
- With the stages of #9188 answered from memory and only a comment changed, the
  build took 37 s, against 40 s without a store (both ran at the same time).
- `prefer: "quick-build"` takes 19 s.

The estimate of 4 to 6 s below does not hold unless the whole-program analyses
and the final passes work on saved summaries. That is the plan above.

## Measured: how far an edit travels

2026-12-25, branch of PR 9071 (`2d0e59af5`), target `standalone`, no wasm-opt.
Each edit is compiled from scratch, and every function is compared with the same
function of the unedited program. "Differs" ignores running numbers: of types,
functions, literals and property sites.

| Program | Functions before the final passes | Edits | Differ before the final passes | Differ in the finished module |
| --- | --- | --- | --- | --- |
| richards (classes) | 326 | 11 | 0 to 1 | 0 to 2; 16 for a new field |
| A program that prints objects | 1,149 | 11 | 0 to 2 | not compared: it runs while compiling |
| Acorn | 1,404 | 9 | 0 to 5 | 1 to 4; 92 for a new field, 415 for a new helper |
| Acorn 8.14.0 to 8.14.1, a real release | 1,404 | about 25 places | 19, and 3 new | 306, and 31 new |

The edits: a comment, a constant, a statement, a renamed local, a new helper, a
new field, another result type, another argument type, a new text, a deleted
statement.

What follows from it:

1. **Facts about other functions hardly travel.** The whole-program analyses
   run over everything, but their answers change for almost no function.
2. **Running numbers travel far.** With them, a new field in richards makes 105
   of 326 functions differ instead of 1, and a new helper 32 instead of 1. They
   belong in a link step.
3. **The final passes over the finished module spread an edit most**, and that
   is numbering too. See the next section.

## Measured: what the final passes really change

2026-12-25, Acorn, `3ca647914`. The table compares functions of the finished
module again, but now those that the final passes add (1,415 of 2,819) are
counted as well, matched by their content. Each column takes one more kind of
running number out of the comparison.

| Edit | Types, functions, globals | and places in `$ReceiverFields` | and the same places as constants | and site numbers |
| --- | --- | --- | --- | --- |
| New helper | 177 | 75 | 17 | 17 |
| New field | 26 | 26 | 26 | 9 |
| Release 8.14.0 to 8.14.1 | 308 | 259 | 218 | 46 |

- `$ReceiverFields` is one record for the whole program, with a field for each
  receiver and property pair (more than 380 in Acorn). Code names a pair by its
  place in the record, as the immediate of a field access and as the constant
  handed to `__bind_layout`, `__lookup_known_own` and `__set_layout_own_slot_N`.
- Site numbers are the constants handed to `__bind_module_field` and
  `__append_compact_record_N`, and the numbers in the names of initial shapes.
- What is left is the edited functions, the functions that take them in, and
  code that lists the program: the start function and the three
  `__receiver_fields_*` functions.

One step has to run as a whole-program analysis: `inlineGuardedMethods` shares
one size budget over all functions, so one function can use up what another
needs.

The link step needs two kinds of
relocation beside types, functions and globals: a place in `$ReceiverFields` and
a site number. Both are plain constants in the code today, so the passes have to
say which constants they are.

The comparison takes such constants out by their value range and by the function
that receives them. It shows the size of the effect; it is not a proof that a
linked module would be equal.

## Measured: where a build spends its time

Acorn, second build in one warm process, 41.4 s, 4 cores:

| Step | Seconds | Depends on |
| --- | --- | --- |
| Read and check the source, lower it to IR | 5.7 | lowering, about 3, is per function |
| Async functions | 0.9 | per function |
| Middle end | 8.4 | per function, and whole-program passes between |
| Freeze, runtime demands, acceptance | 8.7 | walks over every body |
| Emit neutral code | 5.0 | mostly per function |
| Final passes | 11.0 | walks over every body |
| Lower, order, encode | 1.7 | per function, then linking |

About 9 of the 41 s are garbage collection, spread over all steps. No step but
reading the source has to see an unedited function's body, provided a summary
says what the whole-program analyses ask of it.

A rebuild therefore costs: reading and checking the source (about 2.5 s for
Acorn in one file), the edited functions, the analyses over summaries, linking.
**Estimate, not measured, and too low (see the first section): 4 to 6 s instead
of 41 s** in a warm process. A new
process adds the start of the compiler, about 3 s.

## Design

**A rebuild is a fresh build that finds its answers.** There is no second code
path that patches the previous output. Each step on a function is looked up by
everything it reads, so a wrong answer needs a step that reads something it does
not name, and that is what the self-check (`JS2WASM_VALIDATE_PREPARED=1`)
finds.

1. **Local summary** of a function: from its own IR, the options and the
   compiler. It has no positions and no running numbers.
2. **Whole-program analyses** always run, but over summaries. The measurements
   say their answers rarely change, so there is no need to work out in advance
   whom an edit can reach: the next step finds out by comparing.
3. **Two-step look-up.** A step on a function records which facts about others
   it asked for, negative answers included. Looked up first: the function's own
   text, which gives the recorded questions. Then: today's answers to them. If
   they are the ones of last time, the result is reused. A changed fact that the
   function never asked for costs nothing.
4. **Stored result: relocatable code**, not IR. An unedited function needs no IR
   at all, only its summary and its code. This is what saves the walks and the
   garbage collection.
5. **Linking** gives types, functions, literals and property sites their
   numbers, in the order a fresh build does.

Restarting the analyses from the last solution is a later step, needed only if
solving over summaries turns out slow. It has to put back every fact the edited
functions wrote, whoever read those, and run the remaining writers again;
otherwise a removed call leaves a fact too wide and the bytes differ.

### Not covered

- `-O` runs wasm-opt over the whole module, and it has no such look-up. This is
  for builds without it; with `-O` only the steps before it gain.
- Start-up code that runs while compiling runs again when anything it reads
  changed. In a printing program that is the whole program, but it is fast.

## Earlier steps

1. #9376: running numbers and positions leave the stored functions.
2. #9555: error messages that say their own line are numbered as well.
3. The final passes mark the constants that are places in `$ReceiverFields` or
   site numbers, so that a link step can set them.
4. Function summaries (their own issue), then look-up over them.
5. Neutral code from the store (#9188, next step 1), then code after the final
   passes.
6. Linking, and a test that makes random edits and compares each rebuild with a
   fresh build byte for byte.

## Acceptance

- Random edits on the proving programs, Acorn and richards: every rebuild has
  the bytes of a fresh build.
- After a small edit of Acorn, at most 1 % of the per-function steps run.
- The time of a rebuild is reported against a fresh build, with the date.

## Incremental command builds

Use `--watch` to rebuild after a source edit. Use `--cache-dir` to reuse
work between compiler runs. Both paths resolve imports again and check
the inputs of each reused result. An edit that can change the meaning
of a dependent function triggers fresh analysis.

Regression tests compare incremental and clean builds after changes to
imports, arithmetic, output text and native data. They also cover invalid
input, recovery after an error and damaged cache entries.
