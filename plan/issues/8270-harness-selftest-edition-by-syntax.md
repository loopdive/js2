---
id: 8270
title: "Classify untagged harness self-tests by the syntax they use, not as ES5 by path"
status: done
created: 2026-12-21
updated: 2026-12-21
completed: 2026-12-21
priority: high
horizon: s
feasibility: easy
reasoning_effort: max
task_type: bugfix
area: ci, test262
language_feature: n/a
goal: test-infrastructure
sprint: current
related: [7551, 7537, 3639, 8277]
assignee: "ttraenkler/claude-es5"
---

# Harness self-tests written in ES2015+ count as ES5

## Problem

`classifyEdition` (scripts/generate-editions.ts) sends every
`test/harness/*.js` file without `es5id`/`es6id`/`features` to ES5 by path.
Test262 puts no `features:` line on its harness self-tests, so the rule also
claims self-tests that an ES5 engine cannot parse. Example:
`asyncHelpers-throwsAsync-custom.js` is an `async function` with `await`
(ES2017), yet it is one of the 9,029 rows of ES5, the IR path's current
edition and the legacy lane's completed one.

Measured on origin/main 9321ba6ac1, test262 b363f29d3c, over the runner's own
discovery (`editionPaths`): 98 harness self-tests reach the path rule. 34 use
post-ES5 syntax in their own source (`async`/`await`, `let`/`const`, arrow
functions, template literals, object-literal methods, spread), and 8 more
include a harness file written in ES2015 syntax (`deepEqual.js`,
`promiseHelper.js`, `wellKnownIntrinsicObjects.js`).

The H-async cluster of the ES5 IR residue is part of this. `test/harness` holds
21 `asyncHelpers-*` files, and 20 of them do not pass on the IR path. 19 of
those 20 use ES2015+ syntax; `asyncHelpers-asyncTest-func-throws-sync.js` does
not (see Results).

## Implementation Plan

**Module.** `scripts/generate-editions.ts`, the one classifier that the IR
edition gate (`scripts/test262-edition-scope.ts`), the legacy edition ratchet
(`scripts/test262-edition-ratchet.ts`) and the site generator share. Keeping
the code there keeps the test262 path filters correct: the workflow trigger
list, `scripts/test262-paths-match.sh` and
`scripts/check-baseline-floor-staleness.mjs` already list this file, so no CI
file changes.

**Rule.** A harness self-test (a file directly in `<root>/test/harness/`)
belongs to the first edition whose script grammar accepts the test and every
harness file it lists under `includes:`. A harness self-test exercises its
includes, so their syntax is evidence too. A `features:` line still wins
(priority 3 is unchanged). Built-in use (`globalThis`, `ArrayBuffer`) is not
inferred: include code guards most of it with `typeof`, so only syntax is
certain. `flags: [async]` is not a signal either: every async-flagged harness
self-test already uses async syntax, and none of those that stay ES5 carries
any flag, so a flag rule would decide nothing.

**Mechanism.** `syntaxEdition(source)` asks acorn's per-edition parser
(`ecmaVersion` 5, 2015 … 2026, script goal) for the first edition that
accepts the source. The grammar decides, so the code holds no syntax table and
no year table: trailing commas, a hashbang, `let` as an ES5 identifier and
literal forms all come out exact. acorn 8.16.0 was already in the lockfile
(through eslint); it becomes a direct devDependency. It is loaded on first
use, because `baseline-summary-sync.yml` runs this script with no
`node_modules` and no test262 checkout and so never reaches a self-test.

The path test runs on the test262-relative part (`test/harness/<file>`), and
the harness directory is taken from the same prefix, so a checkout that lives
under a directory named `harness` is unaffected. An include that a readable
test names but the checkout lacks throws: it means a broken checkout, not ES5.

**Reuse, no duplicates.** The runner's list reader (`parseList` in
`tests/test262-runner.ts` `parseMeta`) moves to `scripts/test262-frontmatter.mjs`
as `frontmatterList(yaml, name)`. The runner and the classifier both read
`features`/`flags`/`includes` through it, so the classifier sees exactly the
includes the runner loads. The classifier's own `features` loop goes away
(both readers agree on all 48,735 files, so no classification changes).

**Callers.** The site generator's two direct `classifyEdition` calls pass the
absolute path. They passed a checkout-relative one, which was only matched by
substring. With the absolute path the site and the gates classify alike.

**Gate hand-off.** `scripts/test262-edition-reclassified.json` lists every
moved file, with the reason. All of them pass on the legacy completed-edition
lane, and 12 on the IR gate. Without the entries, the first measurement after
the merge reports them as `missing`.

### Acceptance criteria

Correctness:

- A full before/after classification of all runner-discovered files changes
  only `test/harness/*` rows. The complete moved list is printed in this file.
- ES5 shrinks by exactly the moved count, and the receiving editions grow by
  it.
- A local `test262-edition-scope.ts report` with the base IR verdicts as the
  baseline and the post-change path list shows 0 regressions. Moved IR-passing
  files are listed as reclassified.
- The same holds under `--editions completed` (legacy rule, every ES5 row
  passes).
- IR verdicts of the whole `test/harness` directory are unchanged before/after
  (no compiler change; neighbour check).
- A unit test on a fixture test262 tree covers:
  - ES5 harness test stays ES5;
  - `const` → ES2015 and `async` → ES2017;
  - an ES2015 include → ES2015;
  - `features:` wins;
  - a non-harness file is untouched;
  - a missing include throws;
  - a checkout under a directory named `harness` is unaffected;
  - one row per construct maps to its edition, including trailing commas,
    hashbang, `let` as an identifier and literal forms.

Code quality:

- One new rule, no syntax or year table (the grammar decides).
- One frontmatter list reader for the runner and the classifier.
- No change outside the classifier, its callers, the shared list reader, the
  reclassified list and the acorn devDependency.
- No `src/` change, so gc output is byte-identical by construction.

### Ratchet consequence (no `*-baseline.json` is edited)

- **Check 1, counts.** The baseline records ES5 `total: 9029`. A full run now
  sees 8,987 ES5 rows, so the coverage rule reports ES5 as NOT COVERED and
  skips its count floor until main re-records the ES5 entry. While ES5 is
  partial, `--update` refuses (exit 2) to bank any edition. The re-record is a
  reviewed hand edit, filed as
  [#8277](8277-edition-ratchet-rerecord-after-harness-reclassify.md), to land
  right after this issue. ES2015 and ES2017 see more rows than
  their floor totals, so their floors still apply and their pass counts rise.
- **Check 2, per-test `--compare`.** A moved row is now in a ratcheted
  edition (ES2015/ES2017), so a pass → not-pass there still fails the check.
- **Check 3, completed.** Every ES5 row that is present must still pass. A
  moved row leaves this zero-tolerance check and stays under check 2.

## Results

All figures: origin/main 9321ba6ac1, test262 b363f29d3c, measured 2026-12-21
in this worktree.

**Edition counts** (`editionPaths`, the IR gate's own path list, 48,735 files):

| Edition       | Before | After  | Change |
| ------------- | ------ | ------ | ------ |
| ES5           | 9,029  | 8,987  | −42    |
| ES2015        | 11,704 | 11,729 | +25    |
| ES2017        | 690    | 707    | +17    |
| every other   | —      | same   | 0      |

The full classification of all 48,735 files moves 42 rows. All are
`test/harness/*` and all leave ES5. The old and new frontmatter parsers agree
on every field of every file. Moving to acorn and the shared list reader
changes no classification against the earlier syntax-table version (0 of
48,735 rows differ).

**Moved to ES2017 (17), async functions in the test:**
`asyncHelpers-asyncTest-returns-undefined`, `-then-rejects`, `-then-resolves`;
`asyncHelpers-throwsAsync-custom-typeerror`, `-custom`, `-func-never-settles`,
`-func-throws-sync`, `-incorrect-ctor`, `-invalid-func`, `-native`, `-no-arg`,
`-no-error`, `-null`, `-primitive`, `-resolved-error`, `-same-realm`,
`-single-arg`.

**Moved to ES2015 (25):**

- `asyncHelpers-asyncTest-rejects-non-callable`, `-return-not-thenable`
  (`const`); `asyncHelpers-asyncTest-without-async-flag` (object-literal
  method).
- `compare-array-arguments`, `-arraylike`, `-different-elements`,
  `-different-length`, `-falsy-arguments`, `-same-elements-different-order`,
  `-samevalue`, `-sparse` (arrow functions; some also `const`, templates,
  spread).
- `deepEqual-array`, `-circular`, `-deep`, `-mapset`, `-object`,
  `-primitives` (through `deepEqual.js`: `let`, arrow functions, templates,
  rest parameters, methods).
- `detachArrayBuffer-host-detachArrayBuffer` (method, template);
  `nativeFunctionMatcher` (own syntax and its include); `promiseHelper` and
  `wellKnownIntrinsicObjects` (through their includes).
- `verifyProperty-arguments`, `-noproperty`, `-restore-accessor`,
  `-undefined-desc` (arrow functions or a method).

**Cross-check.** The earlier TypeScript syntax-table version and the acorn
version assign the same edition to all 98 self-tests that reach the rule.

**IR verdicts** (local runs, `TEST262_COMPILER_PATH=ir`, standalone, quickjs):

- The 42 moved files at base: 12 pass, 30 not (22 compile_error, 4 fail,
  4 compile_timeout). ES5's harness rows go from 55 pass / 43 not (98) to
  43 pass / 13 not (56): 30 non-passing rows leave ES5's IR residue.
- Neighbour check, all 116 `test/harness` files, before → after:
  64/16/29/7 → 63/15/27/11 (pass/fail/compile_error/compile_timeout). The
  after run ran at load 12 to 14 and four files timed out. Re-run alone,
  `verifyProperty-arguments` passes and
  `propertyhelper-verifyconfigurable-configurable-object` fails, as at base;
  `deepEqual-array` and `-circular` stay compile_timeout (compile_error at
  base, non-passing both times). No pass → not-pass. There is no compiler
  change.

**Gate simulations** (`scripts/test262-edition-scope.ts report`):

| Scope                    | Baseline → run                              | With list               | Without list           |
| ------------------------ | ------------------------------------------- | ----------------------- | ---------------------- |
| IR, `--editions current` | base IR verdicts, 98 → 56 ES5 harness rows  | 0 regressions, 12 listed, exit 0 | 12 `missing`, exit 3 |
| `--editions completed`   | ratchet-baseline verdicts, 9,029 → 8,987 rows | 0 regressions, 42 listed, exit 0 | 42 `missing`, exit 3 |

The completed-scope rows are synthetic: every ES5 row passes but the
baseline's one listed exception, as `test262-edition-ratchet-baseline.json`
records. The edition ratchet on a synthetic all-pass corpus run exits 0 and
prints `ES5 8987 of 9029 rows present` under NOT COVERED.

**Tests.** `tests/issue-8270-harness-edition-syntax.test.ts`: 45 of 45 pass,
40 fail against the base classifier. Neighbour files (the 15 that import
the classifier, the scope gate or the ratchet, and 5 that test the runner's
`parseMeta`): 208 pass, 7 fail, 7 skipped. All 7 failures fail the same way
with the base classifier and runner: `report-error-patterns-edition-scope`
(3,298 Temporal proposal rows in the website data), `issue-542-negative-skip`
and `issue-6476-linked-async-marker` (no QuickJS eval provider in this
container); `issue-3489-test262-module-goal` skips for lack of test262.fyi
inputs.

**Left as is.**

- `asyncHelpers-asyncTest-func-throws-sync.js` stays ES5. It and
  `asyncHelpers.js` are ES5 syntax, but `asyncTest` reads `globalThis`, an
  ES2020 built-in, and a syntax rule does not read built-ins. On the IR path it
  fails on the unmodelled global object, like three other ES5-syntax harness
  tests (`assert-throws-same-realm`,
  `propertyhelper-verifyconfigurable-configurable-object`,
  `verifyProperty-configurable-object`).
- `detachArrayBuffer.js` (ES5 syntax, uses `ArrayBuffer`) stays ES5; it passes
  on the IR path.
- Annex B has the same problem under its own path rule: 154 of the 816 files
  that reach `/annexB/` use ES2015 syntax. Not changed here.
- `FEATURE_EDITION`'s `__proto__: 2027` entry adds no key (a non-object
  `__proto__` value in a literal is ignored). A `features: [__proto__]` test
  falls to the current-draft default, which is 2027 too. Unchanged here.

**Follow-up for main:**
[#8277](8277-edition-ratchet-rerecord-after-harness-reclassify.md) re-records
`scripts/test262-edition-ratchet-baseline.json` (ES5 9,029/9,028 →
8,987/8,986 total/pass, ES2015 total 11,704 → 11,729, ES2017 total
690 → 707) and then removes the 42 `test262-edition-reclassified.json`
entries.

## Review

Adversarial review with fresh context (2026-12-21), given the diff and this
plan. Verdict: changes requested, 2 major and 4 minor findings. Each is
resolved below.

| # | Finding | Resolution |
| - | ------- | ---------- |
| F1 | PR body was the literal `@.tmp/pr-body.md`: no issue link, results or review verdict | Fixed: body rewritten from the file, with this review |
| F2 | After merge ES5 reads as partial: its floor is skipped and `--update` refuses for every edition; follow-up not filed | Fixed: [#8277](8277-edition-ratchet-rerecord-after-harness-reclassify.md) filed and linked; the `--update` refusal is stated above and on coordination PR #7526. The baseline itself stays untouched here (main is its sole writer) |
| F3 | Hand-written syntax table incomplete and inexact (trailing commas, hashbang, `let` as identifier, unreachable arms, no own-key check) | Fixed by the reviewer's second option: the table (about 100 lines) is replaced with acorn's per-edition grammar. New unit rows cover each case |
| F4 | `"/harness/"` anywhere in the path vs a harness dir assuming `<root>/test/harness/` | Fixed: one pattern on the test262-relative tail decides both; fixture test with a checkout under `harness/` |
| F5 | A missing include silently kept the test in ES5 | Fixed: an unreadable test is still no evidence, a missing include of a readable test throws; the fixture test expects the error |
| F6 | Second, independent `includes:` parser beside the runner's `parseList` | Fixed: one `frontmatterList` in `scripts/test262-frontmatter.mjs`, used by the runner and the classifier |
| F7 (found while fixing F3) | The static `import ts from "typescript"` broke `generate-editions.ts` in `baseline-summary-sync.yml`, which has no `node_modules` | Fixed: the parser is loaded on first use; that job has no test262 checkout and never reaches a self-test |
