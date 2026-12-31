---
id: 9948
title: "Show incomplete speed checks separately from measured slowdowns"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
assignee: ttraenkler/codex
priority: high
reasoning_effort: high
feasibility: easy
task_type: ci
area: ci
goal: ci-hardening
related: [9322, 9914]
---

# Speed guard coverage

On 5d49e835797fd, `node benchmarks/speed-guard/run.mjs --base HEAD --only __not_registered__`
printed an empty table and exited 0. Passing `report` a missing base and an equal module printed
`ok` for both. The compiler engineering review found that one missing Octane source also erased
every Octane row from the run.

## Implementation Plan

- Validate the requested names before building. Use the verified files returned by the existing
  Octane fetcher to identify which selected programs can run. Keep every selected name in the report.
- In `benchmarks/speed-guard/run.mjs`, keep the one repeat of failed child processes and extend
  it to malformed timing output. Distinguish an unavailable base from a broken head. Keep the
  timing order, sample durations, round limits and 1.25 threshold unchanged.
- In `benchmarks/speed-guard/verdict.mjs`, report the individual outcomes, accepted losses and
  coverage. Derive the table and process decision from the same classification. Warn on partial
  coverage and stop with a separate status if no comparison or equality proof is available.
- Test invalid selections, incomplete sources, retry, missing and malformed data, equal modules,
  known slowdowns, broken heads and explicit allowances. Check a real run against HEAD.


## Results

The two focused Vitest files passed all 22 tests. Three cases first failed when a paired
timer failure was attributed to the head after checking only the base. The guard now
checks the head separately when the base runs. A paired failure with two healthy controls
or a malformed head timing remains unavailable. A head that fails alone reports its own error.

With Node 25.9.0, running the CLI against
HEAD for Richards produced one identical module, no timings and exit 0. The step summary
agreed. A scratch loader withheld the verified splay.js input. The Splay-only run reported
incomplete coverage and exited 2. Selecting both programs kept Richards in the comparison,
reported Splay as unavailable and warned with exit 0. An unknown name failed before compilation.
