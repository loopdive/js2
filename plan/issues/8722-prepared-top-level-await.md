---
id: 8722
title: "Prepared path: top-level await in the entry module"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: medium
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: [8162, 8333]
---

# Top-level await in the entry module

Measured 2026-12-23 on #8162 plus #8333's branch at `2e359ff915`, Prepared path, standalone, compiled as the CI worker
does: of the 251 files of `language/module-code/top-level-await`, 13 pass. 140 stop at `await outside an async
function`. About 50 more stop because the text is parsed with the Script goal: a test with `flags: [module]` that
imports and exports nothing reads `await /1/` as two divisions, and `await [1]` as an element access.

## Implementation Plan

- **Goal.** A module test's sources are parsed as modules whatever they contain: `moduleGoal` of `analyzeMultiSource`
  sets TypeScript's `moduleDetection: force`. No text is changed. The Prepared entry has an option of that name, which
  the CI worker and the census set from the test's `module` flag. A grammar error in such a source refuses the
  program, as in a single file.
- **Evaluation.** §16.2.1.6.5 runs a module that awaits as an async function's body. The statements from the first one
  that awaits become the body unit of a coroutine, the one #8333 gives an async function
  (`startGeneratorBody` in `src/ir/async/generator-closures.ts`, split out of `lowerGeneratorClosureStart`). A module's
  bindings stay in their homes, which the body unit reaches as well as the module-init does. The statements before it
  stay in the module-init and its chunks.
- **End.** After the module-init the queued jobs run until none is left. Then a rejected evaluation promise throws its
  reason (`IR_DYN_ASYNC_OUTCOME`): nothing can handle it any more. One that is still pending throws an Error, since no
  job is left to settle it. The jobs are run once, after the last source that runs code, not after each module (§9.5).
- **A module that throws.** The queue does not depend on how the code that filled it ended (§9.5.5
  HostEnqueuePromiseJob): each module-init of a program with promises runs in a `try` whose catch runs the queued jobs
  and throws the error on (`runningJobs`). This also changes the order of the jobs in programs without `await`.
- **Homes.** A binding whose initializer awaits has a dynamic home, whatever TypeScript infers. The provenance rule on
  main says so already (a kind it does not model may be the dynamic value).
- **Refused by name.** A module that awaits and that another module imports: its importers have to wait for it
  (§16.2.1.6.1.3). That is the next step. An `await using`, in a module and in an async function: no scope disposes
  its resources yet (#8591 brings `using`).
- **Reuse / removed:** #8333's coroutine, its driver and the job queue as they are; `suspendsAtAwait` replaces the
  second AST walk for `await` in `prepared-import-refusals.ts`, and the arm of `isModuleInitDefaultExport` for it goes.
- **Code-quality acceptance:** no second coroutine start, no arm for the module-init in the frame producer, no second
  walk for `await`.

## Acceptance

Each program of `tests/issue-8722.test.ts` answers as Node does or refuses by name; no pass lost among the module
controls and a sample of the generator and async function files; a program without top-level await keeps its bytes.


## Result

Measured 2026-12-23 with the census of the Prepared path, base `aab80e8382` (#8162 plus #8333's branch at
`2e359ff915`): of the 251 files of `language/module-code/top-level-await`, 13 pass before and 177 after.

- **A value that is never computed.** After an `await`, a statement can leave a value unread that a generator's frame
  cannot hold (`typeof await x;`). `fuseInstructions` leaves out such a value where computing it has no effect: its
  instruction reads no state, writes none, throws nothing and calls nothing (`effectsArePure`, `!isSideEffecting`). A
  getter, a call and a read of an uninitialized binding stay. So do `dyn.to_string` and `dyn.json_stringify`, which
  `effectsOf` calls pure although they run a user's `toString` or `toJSON`.
- **Simplified in the touched code:** starting a generator body is one function for closures and modules; one test for
  `await` (`suspendsAtAwait`) replaces two. 151 control files of generators, async functions, promises and modules give the same binaries before and after.

## Limits

- Three files that passed for a wrong reason no longer do:
  `syntax/export-dflt-assign-expr-await-expr-{func-expression,new-expr,obj-literal}.js`. Before, an
  `export default await …` that nothing imports was left out without a word: `export default await (print("x"), 1);`
  printed nothing. It is evaluated now, and these three are refused, as every default export that defines a function
  (#8161).
- Compile time after a top-level `await`: 100 statements take 40 s, against 4.5 s without it (review of `5534df7553`).
  The cause is the async frame on main (#8333), which another agent looks at.
- Of the other 71: 12 skipped by the runner, 12 `for await`, 12 an exported class (#7842), 11 a `for (let …)` that
  shadows a top-level binding (the same without `await`), 8 a module that awaits and is imported, and single gaps
  (`Promise.withResolvers`, `import()`, a class heritage, a TypeScript parse error).
- A string that no statement reads and that calls `toString` (`` `${await o}`; ``), or that is computed next to a `try`
  with an `await` in it, is refused by name: the frame holds no string.
