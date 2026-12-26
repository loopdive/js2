---
id: 8896
title: "Remove the ordinary pipeline: the direct AST-to-Wasm codegen goes once the Prepared IR path is the default"
status: in-progress
sprint: current
created: 2026-12-24
updated: 2026-12-26
priority: high
horizon: xl
feasibility: hard
reasoning_effort: high
task_type: refactor
area: compiler, codegen, ir
language_feature: compiler-internals
goal: ir-full-coverage
parent: 3518
depends_on: [7354]
related: [3090, 7143, 8177, 8980, 8897, 8898, 8900, 8901, 8902, 8903, 8951, 9142, 9157, 9177, 9214, 9215]
assignee: "ttraenkler/claude-legacy-removal"
origin: "Project lead, 2026-12-24: plan the legacy removal and execute it; use the old code as a source while migrating"
---

# #8896: Remove the ordinary pipeline

Two pipelines compile a program today. The **ordinary** one (`generateModule`, `generateMultiModule`,
`generateLinearModule`) walks the TypeScript AST and writes Wasm; for some functions it takes the IR's body instead. The
**Prepared** one (`wholeProgram: { kind: "prepared-program-required" }`) builds the whole program in the IR. This issue
orders the work until only the second is left.

It replaces the order in Track B of #7143, which deletes the old code syntax kind by syntax kind. The Prepared path shares
only `lowerFunctionAstToIr` with the ordinary one, so no kind has to leave the ordinary one first: it goes as a whole when
nothing asks for it.

## Measured (2026-12-24)

| What | Figure | How |
|---|---|---|
| Lines that die with the four entry points above | about 172,000: `codegen` 111,000, `legacy` 32,000, `codegen-linear` 13,000, `ir` 11,500 | reachability of declarations from `index.ts`, `cli.ts`, the runtime, the optimizer, the test262 and benchmark entries, with and without the four functions |
| Lines of `codegen` that stay, because the Prepared path uses them | about 380,000 lines in declarations it reaches | the same; an upper bound, since a declaration counts whole |
| Lines in `codegen` and `legacy` nothing reaches today | about 800, in 74 declarations | the same |
| test262, standalone, at cbb0964c: ordinary / Prepared / both | 42,742 / 38,750 / 35,227 | CI results of both paths, compared per file |
| Files only the ordinary path passes | 7,515, of which 3,026 are not Temporal | the same |

**On main no product entry can choose the Prepared path:** `src/index.ts`, `src/cli.ts` and `src/compiler.ts` have no
option for it; only the test262, script and benchmark entries reach it. #8980 (`ir: true`, `--ir`) adds one. It refuses the
`wasi` target for now; the switch of the default needs that target too, since the ordinary path serves it today.

## State (2026-12-25, main 1778ad72df)

- **Step 4 came first.** The project lead made the IR path the default (#9177, on main since 06:10 UTC) before the gap was
  closed. The ordinary pipeline, now called the legacy compiler, runs only for `ir: false` or `--no-ir`. What the IR path
  lacks is an error that says so.
- **More can go than the 172,000 lines above.** Followed by module imports, `test262-prepared-entry.ts` reaches nothing in
  `src/codegen` (622,000 lines), `src/legacy` (43,000) and `src/codegen-linear` (18,000): what it needed has moved to
  `src/runtime` and `src/backend` since. The product entry still does, by five imports: `src/ir-option/javascript-program.ts`
  takes `hasStaticModifier`, `src/compiler/output.ts` the C ABI, and `src/ir-option/compile.ts` three helpers of
  `src/compiler.ts`, which imports the legacy compiler. Step 6 shrinks to moving those.
- **What stands before step 5:**
  1. the test262 files only the legacy compiler passes: 1,229 at 3c14229846, about 670 of them `eval` or `Function` texts;
  2. what #9177 refuses: WASI and timers (#9157), the web page (#8053), source maps (#9194), Node's modules, generators at
     the top of a module (#9042), WIT, `--link`, `--utf8-storage`, the C ABI;
  3. 793 test files that import the three folders or compile with them: port, drop or keep each;
  4. the linked Temporal and test262 harness providers, `compileToObject`, `compileToWat` and `createIncrementalCompiler`,
     which only the legacy compiler has.
- Step 3, the archive branch, is made when these are done, right before the deletion.

## State (2026-12-26): removed

The project lead lifted the condition that nothing may be lost ("Retire the old compiler regardless"). Steps 3, 5 and 6
are one change:

- `src/codegen`, `src/legacy`, `src/codegen-linear` and what only they used are gone, about 705,000 lines, with their
  options, scripts, workflows and baselines. An option that only the older compiler had is an error that says so.
- Branch `direct-codegen` keeps the last version.
- Tests that compared the two compilers or read the older one's output are gone. Those that check behaviour compare
  with Node.js. What the IR path still gets wrong is `it.fails` with a comment `#8896 gap:`.
- Faults of the IR path found and repaired on the way. `tests/issue-8896-lost-programs.test.ts` and
  `tests/issue-8896-closure-call-apply.test.ts` hold them:
  - number types (`type i32 = number`) in `compile()`; a timer in a program without an export; `new Function` without
    parentheses; `{ length: a }` as a pattern; `.call` and `.apply` on constant functions; sums of untyped products;
  - `eval` of several statements and indirect `eval` in modules; `total + (await f())`; a file imported only for its
    effects; `console.log(1n)`; a script's own function named like a global one; `Math.random` and
    `process.stdin.read(size)` on WASI; a crash of the compiler on a namespace object; a missing leaf in a nested pattern.
- `scripts/harness-compile-budget.json`, `forEachChildCalls` 231,951 → 250,533: the gate measured the older compiler until now
  and measures the only one from here on. The program and its harness are the same.

What this path still gets wrong and an older test covered is an `it.fails` with a `#8896 gap:` note.

What CI checked for the older compiler and no longer checks:

| Gate or test | Why it went | What covers it now |
|---|---|---|
| IR layering, `src/codegen` directory budget, IR fallbacks, IR-only readiness, cutover corpus, IR adoption table | they measured the way from one compiler to the other | nothing left to measure; `check:ir-layering` stays |
| stack-balance fixups, silent fallbacks, AnyValue box sites, speculative rollback, standalone arms | they counted patterns in `src/codegen` | the IR's verifier; the oracle and coercion ratchets count `src/ir`, `src/backend` and `src/frontend` (oracle also `src/ir-option`, `src/compiler`, `src/shared`) |
| coercion ratchet, 17 names → 5 | the other 12 are functions of `src/codegen` | the five that the runtime still has |
| host-import allowlist | the module imports only what `docs/cli.md` names | `tests/issue-9142-ir-option-refusals.test.ts`, the import checks of the test262 runner |
| guard suite: 2961, 3551, 3565, 3754, 4780 | they tested host imports, demotion to the older compiler and its devirtualization | `check:speed` times the programs that 4780 protected |
| pinned files: 14 of 18 | selection, preclaim and bridge of the older compiler, or run by the Prepared-agreement pins | four stay |
| tests of the test262 regression excusal (3004, 3303) | the older compiler's lane that used the excusal is gone | they run when they are changed |
| test262 lanes "legacy", "standalone-linked", their providers and `scripts/diff-test262.ts` as a gate, with its limit for new uncatchable traps | they ran the older compiler | the queue gates every test of ES5 through ES2015; the daily run has the high-water floor and the edition ratchet |
| "Name the commits since the last green full run" | belonged to the legacy lane | the daily run names the edition that lost |

The test timeout outside test262 is 120 instead of 35 seconds: a program that prints an object compiles the console
library, 10 to 20 seconds alone and more than a minute beside other tests.

Left for later:

- the static planner for calls of closures (`source-closure-invocation*.ts`, `source-closure-callbacks.ts`, about 650
  lines) has no user but its tests, and `src/checker/dts-entrypoint-seeds.ts` only some; the same holds for the async and
  delay projections that only tests set, and for the `runtime-eval` namespace of `src/runtime.ts`;
- `compile()` builds the unit inventory twice;
- comments in about 80 files of `src/` still name files of the deleted folders as the place an algorithm comes from;
- tests that run twice, for `undefined` and for `"standalone"`: both have been the same target since #8089.

### The equivalence gate after the removal (2026-12-26)

All 274 files of `tests/equivalence/` ran on the merged state (444969f3c2 plus the sorted files): 4,145 tests, none fails.
`scripts/equivalence-baseline.json` is edited by hand, because `--update` never lowers a number:

- `passingFloor` 4230 → 4145. Tests that compared with the old compiler, or repeated a program on the JS host lane or on
  WASI, went with it. A program that the IR path answers wrongly stays as `it.fails` with a `#8896 gap:` note.
- `fileCount` 273 → 274.
- `knownFailures` 22 → 0: nine pass now, and thirteen no longer exist under their old names (most expected the
  old compiler's answer, such as `NaN` for a property of `null`, where the tests now expect Node's).

`scripts/equivalence-times.json` holds the times of the new compiler, two files at a time on four cores.

## Order

| Step | What | Done when |
|---|---|---|
| 1 | **Close the gap** by cause, largest first (below) | the set of files that only the ordinary path passes is empty, or each one left has a named reason |
| 2 | **Front door** (#8980): an option of `compile` and a CLI flag that choose the Prepared path, with its errors as ordinary diagnostics, for every target the ordinary path serves | the equivalence tests, the npm corpus and the playground examples run through it in CI |
| 3 | **Archive branch** at the last commit that holds the ordinary pipeline, as `js-host-mode` was made (#8110) | the branch exists and this file names it. Before any large deletion |
| 4 | **Switch the default**, with the ordinary pipeline still selectable for one release | the conditions below hold |
| 5 | **Delete the entry points** and everything only they reach; `experimentalIR` and its overlay (`src/legacy/ir-bridge`) go in the same step | the reachability run finds nothing left of the 172,000 lines |
| 6 | **Rename what stays**: the runtime bodies in `src/codegen` that the Prepared path uses move to `src/runtime` and `src/backend` | `src/codegen` is gone |

`--target linear` may go first. The Prepared path has a linear backend of its own, and the direct one is small. That needs
its own comparison, which has not been made.

### Conditions for step 4

1. **No passing test is lost.** Compare the sets of passing files, not the counts, for test262, the equivalence tests and
   the npm corpus. Totals hide losses: the Prepared path passes 3,523 files that the ordinary one does not.
2. **Speed.** On the 198 number programs on typed arrays of #8951 the Prepared path took 22x V8's time and the ordinary one
   5x (geometric mean, 685d94bc6); #8951 brings the first to 8x. The Prepared path may not be slower than the ordinary one
   on them, nor on the Octane programs.
3. **Size and compile time** of the playground examples and the npm corpus: measured, with a limit the project lead sets.
4. **Temporal** passes through the Prepared path (4,489 files at cbb0964c).

### Deletions before step 4

Only what nothing reaches, in small pull requests, with the files named on the coordination pull request first. Whether a
deletion may update `scripts/dead-export-baseline.json` is D3 of #7143, still open; until it is decided a deletion that
needs it waits.

## The gap by cause

Children of this issue, each built from what the old code does:

| Issue | Cause | Files |
|---|---|---|
| #8902 | the own properties of typed arrays | 80 |
| #8901 | `super` in classes and arrows | 44 |
| #8898 | AsyncDisposableStack and early reads of a `using` name | 52 |
| #8900 | `arguments` in async functions, generators and arrows | 16 |
| #8903 | built-in methods and their receivers | 181 |
| #8897 | the global object | 59 |

Causes other work holds: `eval` and `Function` (812), iterator helpers (195), `import()` (123), Temporal (4,489). Free
after these: module namespace objects, the scopes of loop and `switch` heads, `with`. Measure again before taking one; main
moves by the hour.

## Old code worth reading or adapting

The rule is that of CLAUDE.md: take the algorithm, not the slot types and special cases around it.

| Subject | Where |
|---|---|
| typed array keys and dynamic access | `src/codegen/ta-dyn-own-keys.ts`, `src/codegen/ta-dyn-mop.ts` |
| fast loops over typed arrays and buffers | `src/codegen/dataview-native.ts`, `src/codegen/array-methods.ts` |
| which properties hold only numbers | `src/codegen/numeric-property-analysis.ts` |
| array layouts with holes and extra properties | `src/codegen/vec-overlay.ts` and its siblings |
| Unicode normalization tables | `src/codegen/normalize-tables.ts` |
| `isWellFormed`, `toWellFormed` | `src/codegen/wellformed-native.ts` |
| `parseInt`, `parseFloat`, `isNaN` as values | `src/codegen/standalone-global-functions.ts` |
| string methods written in JavaScript | `src/stdlib/strings.ts` |
| built-in parents of classes | `src/codegen/expressions/new-super.ts` |
| RegExp protocols (`split`, `replace`, `exec`) | `src/codegen/regexp-*-protocol.ts` |

## Acceptance

- `generateModule`, `generateMultiModule`, `generateLinearModule` and `src/legacy` are gone, and no option names them.
- The conditions of step 4 held at the switch, with the runs named here.
- No code was carried over as a copy: what was adapted lives in the IR's layers, and the old form went with its file.
