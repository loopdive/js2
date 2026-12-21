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
related: [7551, 7537, 3639]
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

**Rule.** A harness self-test is ES5 only if neither its source nor the
harness files it lists under `includes:` use post-ES5 syntax. Otherwise it
gets the newest edition of the syntax found. A harness self-test exercises its
includes, so their syntax is evidence too. A `features:` line still wins
(priority 3 is unchanged). Built-in use (`globalThis`, `ArrayBuffer`) is not
inferred: include code guards most of it with `typeof`, so only syntax is
certain. `flags: [async]` is not a signal either: every async-flagged harness
self-test already uses async syntax, and none of those that stay ES5 carries
any flag, so a flag rule would decide nothing.

**Mechanism.** `syntaxFeatures(source)` parses with the public TypeScript API,
as `scripts/test262-module-goal.mjs` already does for the module goal. It maps
each post-ES5 construct to the tag that names it (`arrow-function`, `let`,
`async-functions`, …). The edition then comes from `FEATURE_EDITION`, the table
a `features:` line already goes through, so the code holds no second year
table. An object-literal method has no tag and counts as `shorthand-property`
(same edition).

**Reuse, no duplicates.**

- Priority 3's "newest edition of these tags" loop becomes
  `newestFeatureEdition(tags)`. The `features:` line and the inferred tags
  share it.
- The `features:` list parser becomes `frontmatterList(yaml, key)`. `features`
  and the new `includes` share it, so the parser is not copied.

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
  - one row per syntax-table entry maps to its edition.

Code quality:

- One new rule and one syntax table.
- No second edition table.
- List parsing and tag→edition shared.
- No change outside the classifier, its callers and the reclassified list.
- No `src/` change, so gc output is byte-identical by construction.

### Ratchet consequence (no `*-baseline.json` is edited)

- **Check 1, counts.** The baseline records ES5 `total: 9029`. A full run now
  sees 8,987 ES5 rows, so the coverage rule reports ES5 as NOT COVERED and
  skips its count floor until main re-records the ES5 entry. This is a
  reviewed hand edit, out of scope here. ES2015 and ES2017 see more rows than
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
on every field of every file.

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

**Independent check.** For all 98 self-tests that reach the rule, the edition
assigned equals the first edition whose grammar accepts the test and every
include, as acorn 8.16 parses them (`ecmaVersion` 5 to 2025, script goal):
98 of 98 agree. The 33 per-construct rows of the unit test agree with acorn
too.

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

**Tests.** `tests/issue-8270-harness-edition-syntax.test.ts`: 36 of 36 pass,
33 fail against the base classifier. The 15 test files that import the
classifier, the scope gate or the ratchet: 191 of 192 pass. The one failure,
`report-error-patterns-edition-scope.test.ts` (3,298 Temporal proposal rows in
the website data), fails the same way on base.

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
- `FEATURE_EDITION`'s `__proto__: 2027` entry sets the table's prototype
  instead of adding a key. Behaviour is unchanged: the lookup now reads own
  keys explicitly, as the old numeric comparison did by accident.

**Follow-up for main (not done here).** Re-record
`scripts/test262-edition-ratchet-baseline.json`: ES5 9,029/9,028 →
8,987/8,986 (total/pass), ES2015 total 11,704 → 11,729, ES2017 total
690 → 707. Remove the 42 `test262-edition-reclassified.json` entries once this
PR's edition measurement is on main.
