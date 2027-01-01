# Strategy: a small, general, modular compiler

This is the one document that sets the course of js2. Every session reads it first, whoever started it and whatever
tool it runs in. It holds what lasts: the goal, the target structure, the rules and the way sessions work together.

| What | Where | Who changes it |
| --- | --- | --- |
| Course and rules | this file | the project lead, by word or by approving a PR |
| Sprint goal, lanes, who holds which folder | the **board**: the description of [coordination PR #8775](https://github.com/loopdive/js2/pull/8775) | every session, for its own row |
| Events and questions between lanes | the comments of PR #8775 | every session |
| Plan and result of one piece of work | its issue file in `plan/issues/` | the lane that does it |

`CLAUDE.md` holds the working instructions in detail. Where an older plan says something else, this file wins.

## Goal

Compile existing JavaScript ahead of time to WebAssembly and native programs, correct by test262, as fast as V8, and
able to run npm packages and Node.js programs. One compiler does this with general rules, small enough that one person
can review it.

When two aims conflict, the earlier one wins:

1. **Correct.** No test262 loss, no wrong result.
2. **Not slower.** No measured program loses speed, also not for fewer lines.
3. **Smaller and more general.**
4. **Faster.**
5. **More features.**

## Why the course changes

Measured on 2027-01-01. Sources are at the end.

- **Special cases serve one program.** Of 32,800 bundled lines in `src/backend/wasmgc/program`, 9,300 ran for only one
  of 20 measured programs, nearly always Acorn. Another 8,055 lines recognise text loops in the shape that Acorn
  writes: without them, 7 of 7 Octane programs compile to the same bytes.
- **One behaviour is written many times.** Objects have five layout mechanisms, arrays five forms, and a built-in is
  written again for each. Copied text is only 0.24 % of the lines, so a search for duplicates does not find this.
- **The exception became normal.** The line budget began on 2026-12-31. In the 200 merges after it, 130 changed a
  budgeted layer, 58 of them used a grant to grow it, and the three layers gained about 3,800 code lines.
- **The structure is hard to see.** 27 of 140 folders hold more than 40 files side by side: `src/ir/program` 336,
  `src/runtime/wasmgc/values` 223, `src/backend/wasmgc/program` 193. In the other direction, 184 files have more than
  500 lines, and `src/ir/from-ast.ts` has 15,584.

## Target structure

```text
contracts, wasm <- ir <- frontend-js | frontend-python | frontend-c | frontend-rust
                   ir <- backend-wasmgc | backend-linear
                   ir <- library <- frontend-js
driver -> all of them
```

`a <- b` means that b may import a, never the other way round. No front end knows a backend or another front end, no
backend knows a front end or the library, and nothing imports the driver.

Inside, each question has one place that answers it:

| Question | The one place |
| --- | --- |
| What does this syntax mean? | one lowering per construct, one module each, onto a small IR core |
| What is known about this value? | one analysis of values: its type, its layout, where an access lands, what a call can reach |
| How is this value stored? | one decision after the analysis, one layout mechanism with one general path |
| How does a built-in behave? | the library, written in JavaScript over a small hand-built kernel, where that is at least as fast |
| How does it become code? | a backend behind the shared contract |

A change that answers one of these questions somewhere else is in the wrong place.

## Rules

### Optimizations

1. **General before special.** An optimization is a rule about what a program means: its values, types, effects and
   calls. It never depends on how the source is spelled, nor on names, one package or one benchmark.
   _Example: PR #10689 first recognised the spelling of a binary search. Now any loop that runs while one variable is
   below another gets the one check in front._
2. **Show that it is general.** Before the merge, a new optimization
   - works on the same program written in at least two other ways, as a test;
   - helps at least two unrelated programs, or its PR says why only one can be measured;
   - is measured on all guarded programs, not only on the one it was written for.
3. **Replace, do not add.** The PR that brings the general rule deletes the special cases it covers. If they cannot go
   yet, the PR names the issue that removes them and what stands in the way.
4. **Whole program first, profile second.** First decide statically what is possible at a place, also when several
   things are. A profile then decides which specialised versions stay. The general version always stays and is correct.

### Size

5. **No loss of speed for fewer lines.** Code moves or goes only if no measured program is slower afterwards.
6. **The layers do not grow over a sprint.** At the end of a sprint each layer (middle, built-ins, output) has at most
   as many code lines as at its start. A grant lets one PR go first. The same lane pays it back within the sprint. A
   slimming sprint sets a lower number.
7. **Every PR leaves what it touches slimmer and more modular.**

### Modules

8. **One concept, one folder, one reason to change.** Name a file after what it answers, not after the program or issue
   it was written for.
9. **Keep units small enough to review.**

   | Unit | Aim | Limit for new ones |
   | --- | ---: | ---: |
   | Function | 40 lines | 80 lines |
   | File | 300 lines | 500 lines |
   | Folder, files directly in it | 20 | 40 |

   The limits are in reach: none of the 63 compiler files added in those 200 merges has more than 500 lines, and 610 of
   48,521 functions have more than 80. What is over a limit today may not grow and shrinks when it is touched. Split by concept: two files that always
   change together are one file, and a folder of fragments is no better than a long file.
10. **A folder has a door.** A package or larger folder says in a short README what it answers and which modules others
    may import. Everything else in it is private.
11. **Ship apart only where someone uses it apart.** Each part is an internal package first. It is published on its
    own when it has a user outside this compiler, a stable interface and its own tests. The project lead decides that.

### Proof

12. **Measure before and after, and say where the number comes from.** An estimate is called an estimate.
13. **A reviewer who did not write the PR tries to refute it** on three questions: Is it correct? Is there a more
    general rule? Is it in the one right place?
14. **Strict means checked by a machine.** A rule without a check is a hope. Every rule that can be counted gets one.

### What checks the rules today

| Rule | Check | Still missing |
| --- | --- | --- |
| 1, 3, 4, 8, 11, 13 | review, recorded in the PR body | nothing counts it; the daily check samples three merged PRs |
| 2 | review | a shared test helper that runs one program in several spellings |
| 5, 12 | `quality-lane (speed)` in the merge queue for Octane and Acorn | it stops only losses of 25 % and more |
| 6 | `check:loc-budget`, per PR | a limit per layer for the sprint, which a grant cannot pass |
| 7 | review, `check:dead-exports` | |
| 9 | `check:loc-budget` (1,500 lines), `check:func-budget` (300 lines), `check:flat-dir-budget` (only `src` and `src/ir`) | the limits above, for all folders |
| 10 | `check:package-imports`, for packages | the folders that are still in `src/` |
| Correct | test262 in the merge queue, every edition | |

## Rhythm

**A sprint is one weekly usage limit and has one direction.** The board states it as one sentence and one number, for
example "the middle layer loses 10,000 lines, and nothing gets slower". All lanes work on it, or on something that it
needs. What does not serve it waits, except for a fix that `main` needs.

**Start of a sprint.** Read the last sprint's numbers. Propose the next direction to the project lead, who decides. Cut
the work into lanes that do not share folders. Write goal, numbers at the start and lanes on the board.

**Once a day: the check.** It takes minutes and changes no code. It answers five questions in one comment on PR #8775
and puts the date on the board:

1. Is the sprint number moving? Sizes: `node scripts/check-loc-budget.mjs --layers`.
2. Did the merges since the last check serve the sprint goal? How many grew a layer?
3. Were they general? Read three merged PRs against rules 1 to 3.
4. Did anything get worse: test262, speed, the longest files, the fullest folders?
5. Do lanes collide, wait for each other, or stand still?

**Off track** means one of these, and each has one answer:

| Sign | What happens |
| --- | --- |
| A layer is above its size at the start of the sprint | the next PRs in it only remove lines |
| More than a third of the merges did not serve the goal | the board names them, and those lanes change over or pause |
| A merged PR is a special case | it gets an issue that generalizes it, in the same sprint |
| 40 or more PRs are open, without drafts and held ones | land first, open nothing new |
| The same sign two checks in a row, or the goal itself looks wrong | the project lead is asked, with one recommendation |

**End of a sprint.** Compare with the numbers at the start. Keep what worked, and turn what was broken twice into a
check. A new rule replaces or sharpens an old one where it can: this file stays short enough to read at every start.

## How sessions work together

No session is in charge all the time, because limits run out and tasks change. The board is in charge.

**When you start**

1. Read this file, the board, and the comments on PR #8775 since the last daily check.
2. If the last check is more than a day old, write today's date and your lane beside it on the board, then do the check.
3. Continue your row. Without one, take the first free piece of the sprint and write your row. Do not start a
   direction of your own: propose it in a comment.

**A row on the board** says: lane, session, folders it holds, issue or PR, state, next step, last update with time.

- **One lane per folder.** Who holds a folder restructures it. Others send small fixes, and ask before anything larger.
- **Claim before you start,** not when the PR opens.
- **Edit only your own row,** and read the description again right before you write it, because the last write wins.

**Handing a task to another lane.** Write a comment that names the lane and says what is needed, why, where, and how
both will see that it is done. The other lane answers with yes, no, or a better way. With no answer after a day, the one
who asked may do it, and says so.

**Before your limit runs out, or when you stop**

1. Push the branch, also unfinished.
2. Write the state and the next step into the issue file.
3. Set your row to `free`, so that another session can go on.

A row that nobody has updated for two days counts as free. Whoever takes it says so in a comment first.

**Who decides**

| The project lead | The sessions |
| --- | --- |
| The course, the rules, the sprint goal | how the goal is reached |
| Speed or features given up for something else | order, split and owners of the work |
| A large deletion or restructuring | small cuts that leave the compiled output unchanged |
| A package published on its own, a release | all else that can be undone |

If lanes disagree, the rules decide, then a measurement, then the project lead. A project-lead decision goes into a
comment on PR #8775 the same day, and into this file if it lasts.

## Sources

- Lines per program, text loops, layouts: analysis of 2027-01-01 on main `1552484f`, 20 programs (11 Octane, 8 Are We
  Fast Yet, Acorn), WasmGC only, built without a training profile.
- Copied text: jscpd 4 on main `0009f7fe39`,
  [comment on PR #8775](https://github.com/loopdive/js2/pull/8775#issuecomment-8270288170).
- Package structure: [comment on PR #8775](https://github.com/loopdive/js2/pull/8775#issuecomment-8270547850).
- Grants: issue files changed by the 200 first-parent merges from `4b1602cfe` to `2041836ac`. Layer growth:
  `check-loc-budget.mjs --layers` on `2041836ac` against the sizes recorded for `50839c28ae`.
- File and folder sizes: `2041836ac`, TypeScript files, without Python and generated ones for the file lengths.
- Decisions of the project lead: #10761 (layers), #10820 (packages), PR #10757 (general before special), and the
  comments [8285508812](https://github.com/loopdive/js2/pull/8775#issuecomment-8285508812) (no loss of speed) and
  [8287725321](https://github.com/loopdive/js2/pull/8775#issuecomment-8287725321) (whole program first).
