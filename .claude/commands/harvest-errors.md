# Harvest Test262 Errors

Analyze the latest test262 run results, cross-reference with existing issues, and create new issues for unaddressed error patterns.

## Data source: the measurements of main in GitHub Actions

`test262-sharded.yml` measures the full corpus on main about every two hours, for two targets. Each has an artifact with
one JSON row per test in `results.jsonl`, and the counts in `test262-standalone-ir-report.json`:

| Lane | Artifact |
|------|----------|
| **Standalone** (WasmGC) | `test262-ir-standalone-measurement` |
| **Linear memory** | `test262-ir-linear-measurement` |

Harvest each lane separately and never add up their counts. The files in `loopdive/js2wasm-baselines` are the last ones of
the removed compiler and do not change any more.

## Steps

Run steps 1 to 6 once per lane, then print the two tables (step 8).

1. Fetch the newest measurement of the lane:
   ```bash
   artifact=test262-ir-standalone-measurement
   run=$(gh api "repos/loopdive/js2/actions/artifacts?name=$artifact&per_page=100" --jq \
     '[.artifacts[] | select(.expired == false and .workflow_run.head_branch == "main")] | max_by(.created_at).workflow_run.id')
   gh run download "$run" --repo loopdive/js2 --name "$artifact" --dir ".tmp/$artifact"
   ```
   - Note its commit and date (`baseline_sha`, `timestamp` in the report).
   - To measure uncommitted compiler changes instead (slow): `TEST262_TARGET=standalone bash scripts/run-test262-vitest.sh`.

2. Parse all results and categorize errors:
   - **Extract embedded `#NNNN` issue citations from every failing record's `error`** (dedupe per record, rank by record
     count). The compiler names the tracking issue in many refusals, so this is the best cross-reference: do it first.
   - **Always sub-bucket the `other` / uncategorized error_category — do NOT
     skip it.** "other" is where new patterns hide. Sub-bucket it by `error_signature`,
     like the named categories.
   - **Inspect `negative_test_fail`** (tests that should throw an early/parse
     error but compiled+ran, or vice-versa) — these are real conformance bugs,
     not noise (e.g. import-attributes duplicate-key early-error not enforced).
   - **Compile errors**: group by refusal text; an invalid Wasm binary is a bug of its own class.
   - **Runtime failures**: group by pattern (returned wrong with assert info, null pointer deref, timeout, illegal cast, array OOB, unreachable, uncaught exception)
   - Rows with `scope_official: false` (proposals) do not count in the official total: file no issues for them.
   - `abort_bodies` lists functions that the compiler replaced by a run-time abort, with the refusal: a failing row that has
     them failed because of a missing feature.
   - For each pattern, count occurrences and collect 3 sample file paths

3. Cross-reference with existing issues:
   - Read issue files in `plan/issues/`
   - Match error patterns to existing issue titles/descriptions
   - A cited `#NNNN` names its tracking issue directly. Confirm its status in `plan/issues/`.
   - Mark each pattern as: ADDRESSED (`status: done`), IN PROGRESS (`status: ready` / `in-progress` / `in-review`), or NEW

4. For NEW patterns with >50 occurrences:
   - Create issue files in `plan/issues/` with an id from `node scripts/claim-issue.mjs --allocate`
   - Include: priority (based on count), sample files, root cause analysis, suggested fix
   - Update `plan/issues/backlog/backlog.md`

5. For ADDRESSED patterns where count INCREASED vs the issue's original count:
   - Flag as potential regression
   - Add a note to the issue file

6. (per lane) Collect the lane's pattern/count/status rows for the summary.

7. Repeat steps 1–6 for the other lane.

8. Print two tables, one per lane:

   ```
   Pattern | Count | Status | Issue #
   --------|-------|--------|--------
   ```

9. Commit all new/updated issue files with a descriptive message.

Always check `free -h` before running to ensure enough memory. Never delete test data.
