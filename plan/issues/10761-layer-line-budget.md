---
id: 10761
title: "Line budget per layer of the compiler"
status: done
completed: 2026-12-31
created: 2026-12-31
updated: 2026-12-31
assignee: ttraenkler/claude-slim-down
sprint: current
priority: high
horizon: s
feasibility: medium
reasoning_effort: max
task_type: infrastructure
area: ci
goal: maintainability
related: [3102, 3131, 3400, 10610]
---

## Problem

Project-lead decision of 2026-12-31 (all six steps of the proposal to slim the
compiler down): the size of each layer of the compiler is held where it is, and
a PR that raises it needs a reasoned exception in its own issue file, like
`loc-budget-allow` today.

The size gates bound one file (1,500 lines) and one function (300 lines).
Nothing bounds their sum: a change-set may add 75,000 lines, and a new file is
free. The proposal measured the result on main `0be6ce4ef9` (2026-12-31): the
compiler's core had grown by 187,000 lines (+51 %) since 2026-12-23, part of it
code that came over from the removed old compiler.

### Measured before planning

Size of the layers on main `8d4994b2c1` (2026-12-31 19:09 UTC), from
`node scripts/check-loc-budget.mjs --layers`:

| layer | files | lines (`wc -l`) | code lines |
| --- | ---: | ---: | ---: |
| middle | 1,178 | 215,547 | 148,494 |
| built-ins | 872 | 158,092 | 118,319 |
| output | 513 | 99,640 | 78,734 |
| not budgeted | 1,006 | 199,228 | 163,569 |

The rule replayed over the 200 newest merges on main (first parents of
`383d9596e5`, 2026-12-30 09:48 UTC to 2026-12-31 19:02 UTC, 33 hours), each
merge against its first parent:

- 136 of them changed a source. 104 of those grew a layer and would have
  needed an offset or a grant.
- Net growth in code lines: middle +7,691, built-ins +7,968 (hand-built +664,
  the library written in JavaScript +7,304 in seven merges: TLS, HTTP/2,
  cryptography and certificates for Node), output +4,792. Layers shrank by
  232 lines in all.
- The growth is mostly small: 52 of the 104 merges grew their layers by 30
  code lines or fewer, and 62 by fewer than 50.

## Implementation Plan

**Where the rule lives.** It is a third rule of `scripts/check-loc-budget.mjs`,
next to the file ceiling and the total backstop. That gate already runs in
`.husky/pre-commit`, in `.husky/pre-push`, on every PR (cheap gate, through
`scripts/hooks/quality-ratchets.sh`) and in the merge queue (`quality`, lane
`ratchets`), and it already is change-scoped: it judges a change-set against
its own base and reads no committed baseline. So the rule needs no workflow
change and no baseline, and cannot conflict between PRs.

**Target structure.**

- `scripts/lib/layer-budget.mjs` (new): the layers as path prefixes, the growth
  of a change-set per layer, the grants, the verdict and its text. Pure
  functions over texts.
- `scripts/lib/line-counts.mjs` (new): the two measures, raw lines and code
  lines.
- `scripts/lib/sources.mjs` (new): what a source is, the list of the tree, and
  `readChangeSet`: the changed sources with their text before and after and
  the change-set's own issue files, from one diff.
- `scripts/check-loc-budget.mjs`: the command line and the two file rules.

**The layers** follow the proposal's table. A source belongs to the layer with
the longest matching prefix:

- **middle**: `src/ir/`
- **built-ins**: `src/stdlib/`, `src/ir/program/dynamic-`, `src/ir/realm/`,
  `src/ir/realm-library/`, `src/runtime/wasmgc/values/`,
  `src/backend/wasmgc/resources/`
- **output**: `src/backend/`, `src/runtime/`, `src/wasm/`, `src/emit/`,
  `src/native/`, `src/link/`

Not budgeted: generated sources (`/generated/`, `*.generated.ts`), which follow
what they are generated from, and everything else under `src/` (checker,
command line, the frontends for other languages, test262 support).

**The measure is code lines**: lines that hold code. Blank lines, comments, and
import and re-export statements do not count. A budget in raw lines would
reward deleting comments, and it would charge for splitting a file into
modules, which the file and function ceilings ask for. The count uses the
TypeScript scanner, with the parser for what the scanner cannot know (templates,
regular expressions, which statements are imports).

**The rule.** For each layer, the code lines a change-set adds minus those it
removes must not be above zero, unless the frontmatter of an issue file that
the change-set adds or edits grants a number with a reason:

```yaml
layer-budget-allow-middle:
  count: 412
  reason: "2026-12-31: why the growth cannot be offset in this change-set"
```

One key per layer (`-middle`, `-built-ins`, `-output`). The counts of several
issue files add up, as the growth of a collective PR does. A declaration
without a positive count and a reason is reported and grants nothing. A layer
that shrinks does not pay for one that grows.

**What it reuses, and what it removes.**

- Grants are read with `parseFrontmatterCountReason`, the reader of
  `regressions-allow`. No new parser.
- `listSrcFiles`, `relPath` and `isSrcTs` were copied in the line gate and the
  function gate; both now use `scripts/lib/sources.mjs`.
- The two allowance readers each walked the changed issue files with their
  own loop, and each gate asked git for the change-set twice (sources, then
  issue files); `issueFilesAmong` is the one loop, with `allowancesIn` and
  `numericAllowancesIn` as the pure readers of a change-set read once.
- The line gate's `--update-on-decrease` mode had no caller (the hourly
  writer reseeds with `--update`); it and `bankDecreases` are removed.
- The line gate measured the whole tree on every run. It now reads only the
  changed sources; the whole tree is read by `--all`, `--update`, `--json` and
  `--layers`.

**Acceptance criteria.**

1. A change-set that adds code lines to a layer fails the gate. The message
   names the layer, the growth, the files that grew, and the block that grants
   it.
2. A grant in the change-set's own issue file with a count and a reason lets
   growth up to the count through; a smaller count or a missing reason does
   not.
3. Code that moves between files of one layer, and added comments, blank lines
   and imports, cost nothing. Growth outside the three layers and in generated
   sources costs nothing.
4. The file rules, the whole-tree modes and the function gate behave as
   before: same verdicts, `--json` and `--all` byte-identical.
5. Code quality: no helper exists twice across the two size gates, the rule is
   pure functions with unit tests, and the gate is not slower.

## Result

- `tests/issue-10761-layer-budget.test.ts`: 37 tests. Unit tests of the count
  (comments, imports, templates and regular expressions that contain comment
  marks), of the layers, growth, grants and verdict, and seven runs of the
  gate on change-sets in a scratch repository (criteria 1 to 3).
  `tests/issue-10610-large-base-blobs.test.ts` passes on the shared helper
  `tests/helpers/staged-line-gate.ts`.
- Criterion 4: on main `8d4994b2c1`, `--json` of both gates is byte-identical
  before and after (177,755 and 1,782,491 bytes), and so is the output of
  `--all`. Old and new gates side by side on real merges, each against its
  first parent (the 45 newest on main and the 13 of the 200 newest that carry
  a `loc-budget-allow` or `func-budget-allow`, 51 merges in all): the function
  gate prints the same text on every one, the line gate prints the same file
  verdicts and grants and adds the verdict per layer (28 of the 45 newest grew
  a layer).
- Open PRs on 2026-12-31 20:20 UTC: 12 of 26 grow a layer (8 of them ready,
  by 3 to 394 code lines). They are listed on the coordination PR with the
  recipe.
- Criterion 5: the gate with no changed source takes 385 ms instead of 421 ms
  (best of six on the same box), although it now loads the TypeScript parser:
  it reads the change-set with one diff instead of two and no longer reads the
  tree. Counting the code lines of the largest merge in the sample (76 files)
  takes 0.46 s. `scripts/check-loc-budget.mjs` is 77 lines shorter with the
  new rule in it (369 to 292), `scripts/check-func-budget.mjs` 31 (474 to
  443).

### Left for later

- Each base blob is read with its own `git show`, about 55 ms per changed
  source in each of the two size gates (measured here: 8.4 s for 152 reads).
  `scripts/check-committed-issue-integrity.mjs` has a batch reader (#3964)
  that could serve all three.
- `scripts/lib/net-growth-gate.mjs` keeps its own loop over before and after;
  moving it onto `readChangeSet` needs a filter by folder.
- The sums are not recorded over time. The hourly baseline job could append
  the output of `--layers`.
