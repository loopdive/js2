---
id: 8657
title: "Prepared path: five self-checks ignore the switch and cost 4 to 12 % of the compile time"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir, backend
goal: ir-full-coverage
related: [7380, 7704, 7750, 8339, 8615]
---

# #8657: Prepared path: self-checks that ignore the switch

## Problem

`preparedValidationEnabled()` (#7380, #8339) turns off the checks that re-prove the compiler's own data was not altered
by another compiler module. Test262 workers and production compiles run with it off, tests with it on. The step profile
of #8615 still shows 26 % of the compile in freezing, comparing and validating. This issue finds which calls those are.

## Measurement

2026-12-22 and 2026-12-23, main 7220feeb, Node 25.9, 4 cores, switch off, warm process.

Programs: `language/expressions/addition/S11.6.1_A1.js` (short), `built-ins/Math/abs/name.js` (propertyHelper) and
`built-ins/TypedArray/prototype/reverse/name.js` (TypedArray).

Milliseconds per compile from a CPU profile, time inside the check charged to the function that asks for it:

| Id  | Asking function                                              | Check                                     | short | propertyHelper | TypedArray |
| --- | ------------------------------------------------------------ | ----------------------------------------- | ----- | -------------- | ---------- |
| B   | `planNativePromiseInventoryPreflight`                        | `assertPreparedIrProgram`, whole program  | 160   | 473            | 2,715      |
| A   | `pairOperations` (`native-object-access-requirements.ts`)    | region of every property operation        | 3     | 65             | 2,509      |
| C   | `optimizePreparedIrProgramIr`, `validate`                    | `verifyIrFunction`, after each of 3 passes | 61    | 202            | 1,133      |
| E   | `prepareTypedIrProgram`                                      | two freezes: a copy, then in place        | 90    | 268            | 1,278      |
| D   | `nativeCallAbiBindings`                                      | signature of every call                   | 24    | 49             | 623        |
| F   | `requireNativeBuiltinFunctionRequests`                       | the same request, re-proved at every use  | 27    | 200            | 415        |
| G   | `freezeNativeResourceRecipe`                                 | freeze                                    | 64    | 172            | 287        |
|     | all others                                                   |                                           | 154   | 492            | 1,474      |
|     | **total**                                                    |                                           | 583   | 1,921          | 10,434     |
|     | whole compile, wall                                          |                                           | 2,143 | 7,380          | 33,768     |

Row F counts only its comparison; its other work (`validateRequirements`, literal checks) comes on top.

A, B, C, D and F were then switched off in a copy of the compiler (A keeps its check, once per distinct pair of
buffers). Median of 14, 7 and 7 rounds with rotating order. The binaries are byte-identical in every variant.

| Wall time against today | short   | propertyHelper | TypedArray |
| ----------------------- | ------- | -------------- | ---------- |
| all five                | -20.5 % | -19.2 %        | -31.2 %    |
| all but A               | -17.6 % | -19.8 %        | -23.8 %    |
| all but B               | -3.7 %  | -9.9 %         | -29.4 %    |
| all but C               | -17.5 % | -17.6 %        | -32.6 %    |
| all but D               | -16.6 % | -18.9 %        | -25.7 %    |
| all but F               | -13.6 % | -14.3 %        | -26.2 %    |

B and F carry the gain on the two smaller programs; A, D and F on the large one. C shows no gain of its own beyond the
noise. The rows do not add up: a first run with each one switched off alone showed far smaller gains than the five
together, and the reason is not known. The step is to be judged by all of it together.

## What each check protects, and where it can go

| Id  | Protects against                                                                       | Proposal                                                            |
| --- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| B   | a program changed after preparation; the same check as the "prepared program" stage     | behind the switch                                                   |
| F   | a request altered between two uses in one compile                                       | keep the owner and transaction test, the rest behind the switch     |
| C   | a pass that breaks the IR: a compiler bug, not forged data                              | behind the switch; tests and CI name the pass, as today             |
| A   | the semantic and the projected program disagree on where an operation is                | stays on, once per distinct pair of buffers                         |
| D   | two calls of one binding with different signatures: a real error in the planner         | stays on, once per distinct signature                               |
| E   | later stages trust a frozen root without walking it (#7704)                             | stays; not measured further                                         |
| G   | the same                                                                                | stays; not measured further                                         |

"Once per process" fits none of them: each looks at data of the current program.

## Implementation Plan

1. B and F: guard with `preparedValidationEnabled()`, in the form #8339 used for `requireClosureOwner`. No second flag.
   `planNativePromiseResources` and `planNativeValueResources` keep their own call, because tests hand them programs
   directly.
2. C: the same guard inside `validate`, so that the three call sites stay as they are.
3. A: compare a region when its pair of buffers is first seen. The memo lives in one `pairOperations` call.
4. D: keep the last signature checked per route and compare only when it differs.
5. Order: B and F first, then A and D, then C. A step that shows no gain on its own is left out.

These files are also changed by open PRs (8503, 8560, 8588, 8595, 8599, 8605, 8606, 8610 on 2026-12-22), so the edits
stay local to the named functions.

## Decisions while implementing

- **B leaves a compile with the switch off without any validation of the whole program.** The "prepared program" stage
  is behind the switch too, so the preflight was its only run there, not a repeat. #7380 allows this.
- **F** covers both issuers of builtin requests in the file (bootstrap and public), not only the measured one.
- **D** does not remember a signature: the first call of a route settles the ABI entry, a later call compares its
  signature with it. That is one comparison per call instead of up to four.
- **C is not done.** After B it is the only check of the IR left with the switch off.

## What a Test262 worker compile no longer checks, and where it still runs

- Exactly one selected provider per intrinsic
- Stale allocation or encoding metadata
- A call against the declared signature and globals
- The runtime projection against the semantic program
- An altered builtin function request (F)

The engine catches those that give an invalid module. It cannot catch a wrong provider or a stale encoding.

| Run                                                                  | Checks                 |
| -------------------------------------------------------------------- | ---------------------- |
| Test262 workers, 1 file in 400 (154 files), in every full IR run     | on                     |
| Test262 workers, all other files                                     | off, as before         |
| required guard suite, three real Test262 files                       | on                     |
| every vitest process, unless a test turns them off                   | on                     |

The queue runs the current edition only, so it sees the sampled files of that edition. Before this issue no Test262 run
and no required guard had every check on for a real Test262 file.

The sample is chosen by a hash of the path (`scripts/test262-prepared-self-checks.mjs`). A failure text names the
checks. A sampled file that reaches 60 s with the checks on gets its verdict from a compile without them, and the log
names it: the checks may not fail a file for their own slowness. The summary of an IR run counts both kinds, so that the
sample cannot run empty unnoticed. When the slow check is cured, the sample grows to 1 in
50.

## Result

2026-12-23, base b4648f29 against 551c46bd, Node 25.9, switch off, median of 8 to 16 rounds with rotating order, on a
partly busy machine. The binaries are identical.

| Test262 file                                        | today, ms | wall    | CPU     |
| --------------------------------------------------- | --------- | ------- | ------- |
| `built-ins/TypedArray/prototype/reverse/name.js`    | 28,738    | -12.1 % | -11.8 % |
| `language/expressions/addition/S11.6.1_A1.js`       | 2,599     | -10.9 % | -7.7 %  |
| `built-ins/Math/abs/name.js`                        | 8,170     | -8.5 %  | -7.8 %  |
| `built-ins/RegExp/prototype/exec/S15.10.6.2_A1_T1.js` | 3,293   | -7.8 %  | -5.9 %  |
| `built-ins/Date/prototype/setHours/arg-hour-to-number.js` | 3,529 | -6.6 % | -6.2 % |
| `built-ins/Array/prototype/map/15.4.4.19-8-b-1.js`  | 2,274     | -5.4 %  | -5.5 %  |
| `language/statements/class/definition/methods.js`   | 3,811     | -4.2 %  | -5.2 %  |

This is less than the 19 to 31 % of the experiment above. That one included C, which stays on (it would add up to 9
points), and it skipped the signature comparison of D completely. Changes on main may play a part too.

All 805 proving programs give the same outcome before and after, with the switch off.
300 Test262 files spread over the suite give the same outcome before and after with the switch off, and after with it on.
So do all 154 sampled files, switch off against on (90 binaries, 64 refusals); 9 of them took over 60 s with it on, with
four compiles in parallel.

## Acceptance criteria

1. Output bytes are unchanged for the three programs and the #8615 sample, with the switch on and off.
2. With the switch on, every tampering test gives the same result as before.
3. The three programs are measured again, old and new alternating.
4. Code quality: no new flag, no cache that outlives a call, no check deleted.

## Follow-up, 2026-12-23: the worker asks for the switch before it checks the bundle

PR 8620 made `scripts/test262-worker.mjs` call `setPreparedValidation` before the loop that refuses a compiler bundle
without the strict API. A bundle without it failed with a TypeError of the call, and `scripts/test262-compiler-path.test.mjs`
("actual worker admission refuses missing strict APIs") is red on main since (`issue-tests-select`, merge-queue run
51263474627). `setPreparedValidation` is one of the required names now, and the call follows the loop. A complete bundle
behaves as before.
