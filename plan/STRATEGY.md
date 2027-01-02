# Strategy for a small, general compiler that builds and runs programs faster

This is the one document that sets the course of js2. Every session reads it first, whoever started it and whatever
tool it runs in. It holds what lasts: the goal, the target structure, the rules and the way sessions work together.

| What | Where | Who changes it |
| --- | --- | --- |
| Course and rules | this file | the project lead, by word or by approving a PR |
| Goals, tasks, who holds which folder, scoreboard | the **board**: the description of [coordination PR #8775](https://github.com/loopdive/js2/pull/8775) | the lead of the day; every session its own row |
| Events and questions between sessions | the comments of PR #8775 | every session |
| Requirements, plan and result of one task | its issue file in `plan/issues/` | who creates it, then who works on it |

`CLAUDE.md` holds the working instructions in detail. Where an older plan says something else, this file wins.

## Goal

Compile existing JavaScript ahead of time to WebAssembly and native programs, correct by test262, as fast as V8, and
able to run npm packages and Node.js programs. Make each optimization useful to more programs. Spend less time
compiling them and less time running the result. Keep the compiler small enough for one person to review.

When two aims conflict, the earlier one wins:

1. **Correct.** No test262 loss, no wrong result.
2. **No regressions.** No measured program takes longer to compile or run.
3. **Broader coverage with less code.** One rule replaces several narrower decisions.
4. **Faster compilation and execution.** Measure both independently.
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

## How to generalize an optimization

Start with a fact the compiler proves several times or only recognises in one spelling. Name the programs that
miss out, the repeated analysis to remove and the work the generated program could avoid. Give one session the
shared rule and its consumers. Record the expected savings separately from results.

1. **One analysis of values first.** Ask object flow for type, layout, property access and call targets before
   choosing a representation. Compare each answer at the same program point with today's proofs and actual runs.
   Count missing and conflicting answers. Switch one consumer of class facts only where the shared analysis
   proves every fact it needs. Keep existing decisions for unresolved cases.
2. **Use those facts for property access.** Share the layout and lookup decisions across readers and writers.
   Count all probes, including misses and fallback work. A reduction in helper calls alone proves no speedup.
3. **Implement each built-in once.** Share its semantics across representations. Keep only the operations that
   require knowledge of storage in the runtime kernel.

### What counts as progress

Compare the same programs before and after a compiler change. Keep workload, target, machine and profile settings
fixed. Alternate repeated runs, check identical results and report medians and variation per program. Investigate
unclear differences. A gain in one column or program cannot excuse a regression elsewhere.

| Question | Evidence |
| --- | --- |
| Who benefits? | For each rule, show newly covered and lost sites and unrelated programs on a fixed suite. Verify alternative spellings and cases that must fall back. |
| Does compilation get faster? | Time the full build from the same inputs. Use phase times and counts of repeated passes to explain the change. |
| Does the result run faster? | Measure first call and warm execution separately, outside compilation. Check output and exceptions. |
| Is the compiler smaller? | Run `node scripts/check-loc-budget.mjs --layers` on main. Report net change per layer since the weekly starting commit and distance to each ceiling. Include all merges. Moving code out of the count earns no saving. |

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
3. **Prove the replacement.** Remove a special case in the PR that proves the general rule covers it. An unused
   fast path stays until the rule emits the same code on an example that exercises it. If it must stay, name the
   blocker and follow-up issue. For pure refactors also compare emitted bytes on the guarded programs and check
   refusals and errors.
4. **Whole program first, profile second.** First decide statically what is possible at a place, also when several
   things are. A profile then decides which specialised versions stay. The general version always stays and is correct.

### Size

5. **No loss of speed for fewer lines.** Code moves or goes only if no measured program is slower afterwards.
6. **The layers do not grow from week to week.** At each direction review, every layer (middle, built-ins, output) has
   at most as many code lines as at the one before. A grant lets one PR go first, and the same session pays it back
   within the week. A goal to slim down sets a lower number.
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
| 1, 3, 4, 8, 11, 13 | review, recorded in the PR body | nothing counts it; the daily round samples three merged PRs |
| 2 | review | a shared test helper that runs one program in several spellings |
| 5, 12 | `quality-lane (speed)` in the merge queue for Octane and Acorn | it stops only losses of 25 % and more |
| 6 | `check:loc-budget`, per PR | a limit per layer for the week, which a grant cannot pass |
| 7 | review, `check:dead-exports` | |
| 9 | `check:loc-budget` (1,500 lines), `check:func-budget` (300 lines), `check:flat-dir-budget` (only `src` and `src/ir`) | the limits above, for all folders |
| 10 | `check:package-imports`, for packages | the folders that are still in `src/` |
| Correct | test262 in the merge queue, every edition | |

## Goals

Work is ordered by goals, not by time. **A goal is open until it is met, then the focus moves on.** This replaces the
rolling sprint that ended only when a usage limit was used up.

- **A goal is one sentence and one number that shows when it is met,** for example "The middle layer has 120,000 code
  lines, and nothing is slower".
- **A goal holds parts of the code.** The board names its folders. Two goals never hold the same folder at the same
  time. If a new goal needs a folder that is held, it waits, or the two goals agree on a split on the board.
- **Several goals may run side by side,** as many as have code of their own, and not more than three. Every session
  works for one of them. A fix that `main` needs is always allowed.
- **A goal closes when its number is reached** and a session that did not do the work has measured it again. Its folders
  become free, and the next goal on the list starts. It also closes when a direction review drops it.

The project lead decides which goals there are and their order.

## Tasks

A goal is cut into tasks. Each has an issue file and goes the same way:

1. **Create.** The issue says what is needed, why, which folders it touches, and its **requirements**: what must be true
   at the end, so that someone else can check it. Without them a task is not handed out. Two tasks that run at the same
   time share no files.
2. **Hand out.** One session takes it: its name on the board, `status: in-progress` and `sprint: current` in the issue.
   It claims before it starts, not when the PR opens.
3. **Review.** A session that did not do the work checks each requirement and the rules above, and writes the result
   into the PR. Only then is the `hold` taken off.
   - Met: the PR lands with `status: done`, and the row leaves the board.
   - Not met: the task goes back with a list of what is missing. After the second time the lead cuts it anew.

An issue that no open goal needs has `sprint: Backlog`.

## The lead is a role, not a session

No session runs all the time, so none is in charge for good. **Whoever does the daily round leads until the next one.**
The round is due when the last one on the board is more than a day old. The first session that sees this writes the date
and its name on the board and then does it. A scheduled run does it each morning if nobody came first.

**The daily round** takes minutes and changes no code. The lead

1. updates the **scoreboard** with rule coverage, compile and execution times, speed against V8, net lines and
   gaps per layer, test262 and open PRs. Record the starting commit each week and mark unmeasured results;
2. asks whether the merges since the last round served a goal, and reads three of them against rules 1 to 3;
3. looks for sessions that collide, wait or stand still, and for tasks that wait for a review;
4. gives stalled tasks to someone else, and hands out the next ones;
5. posts one comment on PR #8775: on course or not, and what changed.

**Off track** means one of these, and each has one answer:

| Sign | What the lead does |
| --- | --- |
| A goal's number has not moved in two rounds | cuts the next task smaller, or asks what blocks it |
| A layer exceeds its weekly ceiling | accept only net reductions in that layer until it is back under the ceiling |
| More than a third of the merges served no goal | names them, and those sessions change over or pause |
| A merged PR is a special case | creates a task that generalizes it, before new work in that folder |
| 40 or more PRs are open, without drafts and held ones | everyone lands first and opens nothing new |
| The same sign in two rounds, or a goal itself looks wrong | asks the project lead, with one recommendation |

**The direction review** comes once per weekly usage limit, from the lead of that day. It looks at the course, not at
the tasks: Does the work still match what the project lead wants? Are these still the right goals, and in the right
order? What should be added, changed or dropped? Which rule was broken twice and needs a check, and which rule brought
nothing and can go? Its proposals go to the project lead, who decides. This file stays short enough to read at every
start.

## How sessions work together

**When you start**

1. Read this file, the board, and the comments on PR #8775 since the last daily round.
2. Do the daily round if it is due.
3. Continue your task. Without one, take the first free task on the board. Do not start a direction of your own:
   propose it in a comment.

**A row on the board** says: goal, task, session, folders, PR, state, next step, last update with time.

- **One session per folder.** Who holds a folder restructures it. Others send small fixes, and ask before anything
  larger.
- **Edit only your own row,** unless you are the lead. Read the description again right before you write it, because the
  last write wins.

**When you need something from another session,** create a task as above and name the session in a comment. It answers
with yes, no, or a better way. With no answer after a day, you may do it yourself, and say so.

**Before your limit runs out, or when you stop**

1. Push the branch, also unfinished.
2. Write the state and the next step into the issue file.
3. Set your row to `free`, so that another session can go on.

A row that nobody has updated for two days counts as free. Whoever takes it says so in a comment first.

**Who decides**

| The project lead | The sessions |
| --- | --- |
| The course, the rules, the goals and their order | how a goal is reached |
| Speed or features given up for something else | order, split and owners of the work |
| A large deletion or restructuring | small cuts that leave the compiled output unchanged |
| A package published on its own, a release | all else that can be undone |

If sessions disagree, the rules decide, then a measurement, then the project lead. A project-lead decision goes into a
comment on PR #8775 the same day, and into this file if it lasts.

## Sources

- [Cut plan](https://github.com/loopdive/js2/pull/8775#issuecomment-8288341499),
  [keep fast paths until replaced](https://github.com/loopdive/js2/pull/8775#issuecomment-8288685859)
  and [net change on main](https://github.com/loopdive/js2/pull/8775#issuecomment-8300312133).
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
