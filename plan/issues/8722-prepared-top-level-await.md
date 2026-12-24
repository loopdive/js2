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
- **Each statement once.** TypeScript 5.9.3 parses a module again from its first `await`. Where its first parse cut the
  text into other statements (an object literal right after `await`), it appends some of them a second time:
  `await {}; f();` called `f` twice. `parseUserSource` drops the ones the second parse has covered.
- **A Script that awaits is refused by name.** There `await` is no keyword, and the text a SyntaxError.
- **Evaluation.** §16.2.1.6.5 runs a module that awaits as an async function's body. The statements from the first one
  that awaits become the body unit of a coroutine, the one #8333 gives an async function
  (`startGeneratorBody` in `src/ir/async/generator-closures.ts`, split out of `lowerGeneratorClosureStart`). A module's
  bindings stay in their homes, which the body unit reaches as well as the module-init does. The statements before it
  stay in the module-init and its chunks.
- **End.** After the module-init the queued jobs run until none is left. Then a rejected evaluation promise throws its
  reason (`IR_DYN_ASYNC_OUTCOME`): nothing can handle it any more. One that is still pending throws an Error, since no
  job is left to settle it. The jobs are run once, after the last source that runs code, not after each module (§9.5).
- **A module that throws.** The queue does not depend on how the code that filled it ended (§9.5.5
  HostEnqueuePromiseJob): each module's initializer in a program with promises runs in a `try` whose catch runs the
  queued jobs and throws the error on (`runningJobs`). This also changes the order of the jobs in modules without `await`. The initializer of a
  text that `eval` runs has no such `try`, since the program may catch its error; a Script has none either, and runs no job after an error, as in Node.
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
controls and a sample of the generator and async function files. A program without top-level await keeps its bytes, except a module that
reads its own namespace object (45 to 49 bytes more in two programs), a module with promises, whose initializer runs in a `try`, a program of several modules with promises, whose jobs run once, and a program with
promises and an indirect eval, whose text no longer runs the queued jobs: they wait for the end of the script, as in Node.


## Result

Measured 2026-12-23 with the census of the Prepared path, base main `3d4df07838` with #8162's branch merged in:

- 251 files of `language/module-code/top-level-await`: 13 pass before, 177 after.
- 151 positive files of `language/{module-code,import,export}`: 46 pass, no verdict changed.
- 151 control files of generators, async functions and promises: 108 pass, no verdict changed. 72 of them, all with
  promises, had other bytes, since every initializer ran in a `try` then; the other 79 answer the same bytes or message. The `try` is now a module's alone.
- **Simplified in the touched code:** starting a generator body is one function for closures and modules; one test for
  `await` (`suspendsAtAwait`) replaces two; `irTypeAssignable` leaves `from-ast.ts` for a module of its own.

## Limits

- A module that throws runs every queued job, also those that a job queues. Node stops partway: of nine chained jobs before a `throw`
  it runs four. The specification does not say when a host stops. A module that throws while a job queues itself again and again
  never ends; Node ends it, and so did this path before.
- Modules run in the order of their file names, not of their imports, so which one throws first can differ from Node. It is so on main.
- Three files that passed for a wrong reason no longer do:
  `syntax/export-dflt-assign-expr-await-expr-{func-expression,new-expr,obj-literal}.js`. Before, an
  `export default await …` that nothing imports was left out without a word: `export default await (print("x"), 1);`
  printed nothing. It is evaluated now, and these three are refused, as every default export that defines a function
  (#8161).
- Compile time after a top-level `await`: 100 statements took 40 s, against 4.5 s without it (review of `5534df7553`);
  100 pairs of an addition and a call took 2.5 s against 0.7 s at `d3527ab538`.
  The cause is the async frame on main (#8333), which another agent looks at.
- Of the other 71: 12 skipped by the runner, 12 `for await`, 12 an exported class (#7842), 11 a `for (let …)` that
  shadows a top-level binding (the same without `await`), 8 a module that awaits and is imported, and single gaps
  (`Promise.withResolvers`, `import()`, a class heritage, a TypeScript parse error).
