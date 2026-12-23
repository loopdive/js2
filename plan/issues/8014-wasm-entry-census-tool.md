---
id: 8014
title: "Call census tool: function entries of one warm call of a module without imports"
status: done
sprint: current
created: 2026-12-15
updated: 2026-12-16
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
| `scripts/wasm-census/count.mjs`                           | `countEntries(bytes, { init, run, expect, optimized })`: one warm call's entries      |
| `scripts/wasm-census/families.mjs`                        | the family table as data; `familyOf`, `summarize`, `shortName`                        |
| `scripts/wasm-entry-census.mjs`                           | the command line; `package.json` script `census:entries` (plain `node`)               |
| `tests/issue-8014-wasm-entry-census.test.ts`              | soundness rows 1-4, the table on the fixture, the command line's TSV, the size limits |
| `tests/fixtures/prepared-benchmark/census-9f759c8dd0.tsv` | the plan's input census, moved here unchanged                                         |
| `tests/fixtures/prepared-benchmark/census-*.wat`          | the test's two modules in the text format (review round 1)                            |
| `plan/issues/7986-acorn-tracked-benchmark.md`             | the parent plan; "Slices" names this issue, "Inputs" gives the TSV's new place        |

Reused: `collectFunctionSizes` (`scripts/check-func-budget.mjs`) for the size check. Not carried over from the scratch
census: the Binaryen text rewrite, its call-site and allocation counters, its hand list of the program's functions.

### Design

Where the plan is silent, the simplest option was taken; those choices are marked "(choice)".

- **Rewrite.** One memory section of `ceil(8 × functions / 65,536)` pages, minimum equal to maximum (choice), inserted
  after the last type, import, function or table section, so before a tag or global section. The export section gets
  one more entry, `__census_memory`. Each body keeps its local declarations byte for byte and then starts with
  `i32.const 0; i32.const 0; i64.load offset=8i; i64.const 1; i64.add; i64.store offset=8i` (the address sits in the
  memory offset, so only unsigned LEB128 is written; choice). Body and section sizes are re-encoded; every other
  section, custom ones included, is copied as it is. No function, type, global, local, table, tag or data index moves.
- **Valid input.** `countEntries` compiles the module first and refuses one that does not compile, with the engine's
  reason: the added memory can make an invalid module valid (an `i64.store` without a memory would then write the
  counters). It also refuses an `init` or `run` that is not an exported function. So `instrumentEntries` always sees a
  module with functions and an export section, and its memory has at least 1 page, as the plan's row 1 asks.
- **Local types.** Number types `0x7B`-`0x7F`, the abstract shorthands `0x69`-`0x74` (Wasm 3.0's `exn` to `noexn`), and
  `0x63`/`0x64` followed by an s33 heap type that is one of those or a non-negative type index. Anything else (a
  `stringref`, an exact reference) is refused with the function's index.
- **Refusals.** Imports, a memory, an existing `__census_memory` export, a `metadata.code.*` custom section; the
  message lists every reason that applies (choice). An active data segment needs a memory: with one, the memory's
  refusal covers it; without one, the module does not compile. Passive segments and the data count section are copied
  unchanged.
- **Names.** From the name section's function names, keyed by index (names repeat: `__str_equals` twice). An unnamed
  function gets the empty name and the family `unclassified` (choice). A name for a function the module does not have
  is ignored, as engines do.
- **Counting.** `init` once, three warm-ups, five measured calls from zeroed counters. A measured call that differs
  from the first names the lowest differing function. With `expect`, every call of `run` (warm-ups included) must
  return it by `Object.is` (choice): `-0` is not `0`, and an i64 result, a BigInt, never equals a JSON number; the
  error shows both with `util.inspect` (`8n`, `'8'`, `-0`). A compile error, trap or WebAssembly exception becomes an
  error that names the step (`census: run() threw a WebAssembly exception`). A `run` that enters no other function is
  refused as folded unless the caller marks the module optimized (`optimized`, `--optimized`): the plan's row 4 is
  about the raw module, and an optimizer may inline every callee. The result lists every function with its entries.
- **Families.** The lead's table, family for family and pattern for pattern in its order, one entry per pattern; on
  every function name of the four modules under "Results", no name it matches changes family. First match wins, on the
  name with the realm prefix shortened to `NR:`. Each addition is its own entry, marked `// added`: for the 13 missed
  helpers, `read` gains `NR:builtins:stringVirtualOwn` and `js.object.string-primitive-index`; `eq` gains
  `__same_read_(builtin|object)` (identity tests of a read's result); new families `layout` (`__bind_layout`,
  `__retire_layout`, `__lookup_layout_own`, `__lookup_layout_parent`, `__bind_module_field`) and `record`
  (`__create_compact_record`, `__record_transition`, `__record_absent_on_parents`, `__materialize_record`) follow the
  lead's last family. `layout` also takes `__bind_direct_layout`, new at main `9dc213c3ba`, and `call` takes
  `__realm_builtin_caller_\d+`, Binaryen's name for the second of two `__realm_builtin_caller` functions in the O4
  modules. The program rule runs after the table (choice), so `<module-init>` stays in `init` and `number_toString` in
  `num`: the raw module of `9f759c8dd0` then has the plan's 398 program functions.
- **Output.** Default: totals, entries per family and the 15 most entered functions, in columns whose headers align
  with their values. `--tsv`: two `#` lines (sha256, bytes, function count; the call, total, entered functions,
  elapsed seconds), then `index\tname\tentries` and one row per entered function in index order. Both show a
  backslash, tab, CR or LF in a name as `\\`, `\t`, `\r` or `\n`, so a TSV row keeps three columns. Elapsed is
  `process.uptime()`, the whole process, as the plan timed it (choice). Exit 2 on a usage error (an unknown option, a
  missing value, an `--expect` that is not JSON, no module or no `--run`), printed with the usage line; 1 when the
  census fails.

### Acceptance

- `npm test -- tests/issue-8014-wasm-entry-census.test.ts` passes: soundness rows 1-4 of #7986, no entered row of the
  fixture TSV `unclassified`, the size check.
- `pnpm -s census:entries /tmp/a/acorn.wasm --init __module_init --run parseSelf --expect 422 --tsv` equals the fixture
  TSV after `grep -v '^#'` on both, in under 10 s on a 4-core box.
- `git grep -il 'acorn\|parseSelf' -- scripts/wasm-census` prints nothing; `pnpm -s check:orphaned-scripts` passes.
- Code quality: one instrumenter and one family table; every new code file (the four scripts and the test) at most 200
  lines and every function at most 60 (checked by the test); `npx prettier --check` on the new code files passes;
  `git diff --stat origin/main...HEAD -- src` is empty.

## Results

Measured on 2026-12-16, after review round 1, on a 4-core box shared with other agents' work, with Node v22.23.5, on
the branch at its merge of main `32824118aa`. Load is the 1-minute average before and after each run.
`/tmp/a/acorn.wasm` is #7986's name for the raw Acorn module of main `9f759c8dd0` (sha256 `01daa89294cd…`).

| Check                                                                                                                                                                                                                           | Result                                                                                                                 | Load          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------- |
| `npm test -- tests/issue-8014-wasm-entry-census.test.ts`                                                                                                                                                                        | 37 passed; vitest 8.89 s, process 9.9 s                                                                                | 18.33 → 18.21 |
| `pnpm -s census:entries /tmp/a/acorn.wasm --init __module_init --run parseSelf --expect 422 --tsv > .tmp/m.tsv`, then `diff <(grep -v '^#' .tmp/m.tsv) <(grep -v '^#' tests/fixtures/prepared-benchmark/census-9f759c8dd0.tsv)` | `diff` prints nothing; 18,713,225 entries in 598 of 1,430 functions; elapsed 5.7 s                                     | 15.28 → 15.02 |
| The same command on main `9dc213c3ba`'s raw module (sha256 `3619b1f203dc…`)                                                                                                                                                     | 18,331,373 entries in 599 of 1,431 functions; every function equal by index to the lead's `census.json`; elapsed 5.2 s | 15.66 → 15.85 |
| The same command with `--optimized` on `9dc213c3ba`'s O4 module, names kept (sha256 `0b7f155be442…`)                                                                                                                            | 10,554,008 entries in 452 of 879 functions; none `unclassified`; elapsed 4.4 s                                         | 16.24 → 16.14 |
| The same command with `--optimized` on `9f759c8dd0`'s O4 module (sha256 `26c7a8feb619…`)                                                                                                                                        | 10,824,362 entries in 451 of 878 functions, the plan's figure; none `unclassified`; elapsed 4.5 s                      | 16.34 → 16.24 |

The plan's under-10-s bound holds at a load of 15 to 18 on 4 cores. The family summary of `9f759c8dd0` gives the
plan's figure for the program: 936,064 entries in 218 of its 398 functions. Round 1 changed no count: the TSV rows of
both raw modules equal round 0's, and so do the O4 totals. In the summaries, `__realm_builtin_caller_491` (1,601
entries in each O4 module) moved from `unclassified` to `call`.

At this head:

- `git grep -il 'acorn\|parseSelf' -- scripts/wasm-census` prints nothing.
- `pnpm -s check:orphaned-scripts`: OK, 48 orphaned of 317 (baseline 49; `scripts/byte-diff-corpus.mts` is no longer
  orphaned on main, not banked here).
- `npx prettier --check` on the code, the test and `package.json` passes, and on both issue files with
  `--ignore-path /dev/null` (the TSV and `.wat` fixtures have no prettier parser).
- `git diff --stat origin/main...HEAD -- src` is empty.

Seeded defects, each run against a copy of the final test, are all caught (failing tests in brackets). The review's 23:
the s33 heap type read as one byte (3), any byte accepted as a heap type (4), exnref refused (3), v128 refused (3), the
export count written as one byte (2), name indices not bounded (1), a memory not refused (2), 2 or 4 measured calls
instead of 5 (1 each), measured calls compared by their total (4), warm-up results not checked (1), `expect` compared
with `!=` (3) or `!==` (1), the copy compiled instead of the original (1), the folded check never applied (1) or blind
to `optimized` (1), a WebAssembly exception not named (2), Binaryen's renamed caller unclassified (1), TSV rows sorted
by entries (1), TSV names not escaped (1), usage errors exiting 1 (4), the summary throwing (1), its header one column
off (1). Round 0's: the memory section appended at the end (17) or placed after the tag section (14), pages rounded
down (16), the slot address off by one function (12), stringref taken for an abstract type (2), no warm-up (2),
counters not zeroed (10), the first call aliased instead of copied (3), the folded check off by one (1).

Not done here: the 7986 file this PR adds refers to files that are not on main yet:
`plan/design/2026-12-15-prepared-program-facts.md`, `plan/notes/7682-acorn/7986.notes.md`, the other inputs under
`plan/notes/7682-acorn/7986/` (`categories.mjs`, `micro-tokenizer/`, `paired-c44cbb9c41/`) and the issue files of its
related 7985, 7987, 7988, 7991, 7992 and 7993. They come with the plan branch, whose PR takes main's copy of the 7986
file and deletes `plan/notes/7682-acorn/7986/census-9f759c8dd0.tsv`, the source half of the fixture's move.
