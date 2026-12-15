---
id: 8014
title: "Call census tool: function entries of one warm call of a module without imports"
status: done
sprint: current
created: 2026-12-15
updated: 2026-12-15
completed: 2026-12-15
priority: high
horizon: s
feasibility: medium
reasoning_effort: max
task_type: infrastructure
area: tooling
goal: performance
parent: 7986
related: [7986, 7682]
assignee: "ttraenkler/claude-perf"
---

# #8014 — Call census tool: function entries of one warm call

Slice 1 of [#7986](./7986-acorn-tracked-benchmark.md): its "What changes" item 1 and "Slice 1: census tool".

## Problem

"How many functions does one warm self-parse enter?" had one source: the lead's scratch census. It rewrites
`wasm-opt --print` text, takes about two minutes, lives outside the repository, and its family table misses 13
helpers (the 11 entered ones: 1,417,558 entries at main `9f759c8dd0`). The entry-count criteria of #7986's other slices
need a repository command that anyone runs in seconds.

## Implementation Plan

### Files

Nothing under `src/` changes.

| File                                                      | Concern                                                                               |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `scripts/wasm-census/instrument.mjs`                      | `instrumentEntries(bytes) -> { binary, functions }`: the binary rewrite, pure         |
| `scripts/wasm-census/count.mjs`                           | `countEntries(bytes, { init, run, expect })`: one warm call's entries per function    |
| `scripts/wasm-census/families.mjs`                        | the family table as data; `familyOf`, `summarize`, `shortName`                        |
| `scripts/wasm-entry-census.mjs`                           | the command line; `package.json` script `census:entries` (plain `node`)               |
| `tests/issue-8014-wasm-entry-census.test.ts`              | soundness rows 1-4, the table on the fixture, the command line's TSV, the size limits |
| `tests/fixtures/prepared-benchmark/census-9f759c8dd0.tsv` | the plan's input census, moved here unchanged                                         |
| `plan/issues/7986-acorn-tracked-benchmark.md`             | the parent plan; "Slices" names this issue, "Inputs" gives the TSV's new place        |

Reused: `collectFunctionSizes` (`scripts/check-func-budget.mjs`) for the size check. Not carried over from the scratch
census: the Binaryen text rewrite, its call-site and allocation counters, its hand list of the program's functions.

### Design

Where the plan is silent, the simplest option was taken; those choices are marked "(choice)".

- **Rewrite.** One memory section of `max(1, ceil(8 × functions / 65,536))` pages, minimum equal to maximum (choice),
  inserted after the last type, import, function or table section, so before a tag or global section. The export
  section gets one more entry, `__census_memory`; a module without one gets one, placed by the same spec-order rule.
  Each body keeps its local declarations byte for byte and then starts with
  `i32.const 0; i32.const 0; i64.load offset=8i; i64.const 1; i64.add; i64.store offset=8i` (the address sits in the
  memory offset, so only unsigned LEB128 is written; choice). Body and section sizes are re-encoded; every other
  section, custom ones included, is copied as it is. No function, type, global, local, table, tag or data index moves.
- **Local types.** Number types `0x7B`-`0x7F`, the abstract shorthands `0x69`-`0x74` (Wasm 3.0's `exn` to `noexn`), and
  `0x63`/`0x64` followed by an s33 heap type that is one of those or a non-negative type index. Anything else (a
  `stringref`, an exact reference) is refused with the function's index.
- **Refusals.** Imports, a memory, an existing `__census_memory` export, an active data segment, a `metadata.code.*`
  custom section; the message lists every reason that applies (choice). An active data segment needs a memory, so it
  never stands alone; its test sees it beside the memory's reason. Passive segments and the data count section are
  copied unchanged.
- **Names.** From the name section's function names, keyed by index (names repeat: `__str_equals` twice). An unnamed
  function gets the empty name and the family `unclassified` (choice).
- **Counting.** `init` once, three warm-ups, five measured calls from zeroed counters. A measured call that differs
  from the first names the lowest differing function. With `expect`, every call of `run` (warm-ups included) must
  return it (`===`; choice). A `run` that enters no other function is refused as folded. The result lists every
  function with its entries as a number.
- **Families.** The lead's table, pattern for pattern; on every function name of the three modules under "Results",
  no name it matched changes family. First match wins, on the name with the realm prefix shortened to `NR:`. Additions
  for the 13 missed helpers: `read` gains `NR:builtins:stringVirtualOwn` and `js.object.string-primitive-index`; `eq`
  gains `__same_read_builtin` and `__same_read_object` (identity tests of a read's result); new families `layout`
  (`__bind_layout`, `__retire_layout`, `__lookup_layout_own`, `__lookup_layout_parent`, `__bind_module_field`) and
  `record` (`__create_compact_record`, `__record_transition`, `__record_absent_on_parents`, `__materialize_record`).
  `layout` also takes `__bind_direct_layout`, new at main `9dc213c3ba`. The program rule runs after the table (choice),
  so `<module-init>` stays in `init` and `number_toString` in `num`: the raw module of `9f759c8dd0` then has the
  plan's 398 program functions.
- **Output.** Default: totals, entries per family and the 15 most entered functions. `--tsv`: two `#` lines (sha256,
  bytes, function count; the call, total, entered functions, elapsed seconds), then `index\tname\tentries` and one row
  per entered function in index order. Elapsed is `process.uptime()`, the whole process, as the plan timed it
  (choice). Exit 2 on a usage error, 1 on a refusal or failed check.

### Acceptance

- `npm test -- tests/issue-8014-wasm-entry-census.test.ts` passes: soundness rows 1-4 of #7986, no entered row of the
  fixture TSV `unclassified`, the size check.
- `pnpm -s census:entries <M>/acorn.wasm --init __module_init --run parseSelf --expect 422 --tsv` equals the fixture
  TSV after `grep -v '^#'` on both, in under 10 s on a 4-core box.
- `git grep -il 'acorn\|parseSelf' -- scripts/wasm-census` prints nothing; `pnpm -s check:orphaned-scripts` passes.
- Code quality: one instrumenter and one family table; every new file at most 200 lines and every function at most 60
  (checked by the test); `npx prettier --check` on the new files passes; `git diff --stat origin/main -- src` is empty.

## Results

Measured on 2026-12-15 on a 4-core box shared with other agents' work, Node v22.23.5, branch base main `5cb8f4fcf7`.
Load is the 1-minute average from `uptime` before and after each run.

| Check                                                                                                                                                                                                                                                           | Result                                                                                                                 | Load          |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------- |
| `npm test -- tests/issue-8014-wasm-entry-census.test.ts`                                                                                                                                                                                                        | 22 passed; vitest 5.45 s, process 6.5 s (3.41 s at load 8.5, 23:20)                                                    | 14.89 → 15.30 |
| `pnpm -s census:entries .../perf-main-9f759c8d/.tmp/acorn-perf/acorn.wasm --init __module_init --run parseSelf --expect 422 --tsv > .tmp/m.tsv`, then `diff <(grep -v '^#' .tmp/m.tsv) <(grep -v '^#' tests/fixtures/prepared-benchmark/census-9f759c8dd0.tsv)` | `diff` prints nothing; 18,713,225 entries in 598 of 1,430 functions; elapsed 3.6 s                                     | 13.81 → 14.46 |
| The same command on main `9dc213c3ba`'s raw module (sha256 `3619b1f203dc…`)                                                                                                                                                                                     | 18,331,373 entries in 599 of 1,431 functions; every function equal by index to the lead's `census.json`; elapsed 4.5 s | 14.55 → 14.47 |
| The same command on `9dc213c3ba`'s O4 module, names kept (sha256 `0b7f155be442…`)                                                                                                                                                                               | no error; 10,554,008 entries in 452 of 879 functions; elapsed 5.3 s                                                    | 15.00 → 14.60 |
| The same command on `9f759c8dd0`'s O4 module (sha256 `26c7a8feb619…`)                                                                                                                                                                                           | 10,824,362 entries in 451 of 878 functions, the plan's figure; elapsed 3.8 s                                           | 11.69 → 11.64 |
| `git grep -il 'acorn\|parseSelf' -- scripts/wasm-census`                                                                                                                                                                                                        | prints nothing                                                                                                         |               |
| `pnpm -s check:orphaned-scripts`                                                                                                                                                                                                                                | OK, 48 orphaned of 317 (baseline 49; `scripts/byte-diff-corpus.mts` is no longer orphaned on main, not banked here)    |               |
| `npx prettier --check` on the code, `package.json` and both issue files                                                                                                                                                                                         | passes (the TSV is data with no prettier parser)                                                                       |               |
| `git diff --stat origin/main -- src`                                                                                                                                                                                                                            | empty                                                                                                                  |               |

The plan's under-10-s bound holds at a load of 11 to 15 on 4 cores. The family summary of `9f759c8dd0` gives the
plan's figure for the program: 936,064 entries in 218 of its 398 functions. In `9dc213c3ba`'s O4 module, one entered
function is `unclassified` (`__realm_builtin_caller_491`, 1,601 entries): Binaryen suffixes a repeated name.

Seeded defects, each run against the test and restored: memory section appended at the end (10 tests fail), pages
rounded down (1), slot address off by one function (7), active segments taken for passive (1), the abstract range
widened to accept `stringref` (3), no warm-up (2), counters not zeroed (7), the folded check off by one (1).
