---
id: 9980
title: "Skip unused text and performance reports in the npm entry probe"
status: done
created: 2026-12-27
updated: 2026-12-27
assignee: ttraenkler/codex
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: ir
goal: npm-library-support
language_feature: modules
horizon: s
sprint: current
related: [3995, 9967, 9970, 9971]
---

# Build the binary that the catalog validates

The npm package-entry probe returns binary length, validation, errors and warnings.
It discards the WAT text and the per-site performance report. Requesting the
report also records instruction sites in the absence of a source map. Large
entries already approach the 12 GiB heap limit before optional reports.

## Acceptance

- Compile the same pinned entry with the same target, host bridge and language
  settings, with the original heap, stack and time limits.
- Compare emitted bytes, validation and source diagnostics with the earlier
  options. Include a successful entry, runtime warning and syntax refusal.
- Keep package failures visible and keep all runtime tests separate. Do not
  change compiler defaults, benchmark settings or the published JSON by hand.

## Verification on 2026-12-27

On be71ba27777f with Node 25.9.0, Redux 5.0.1 produced the same nine
diagnostics and the same validated 15,199 bytes under both settings.
The binary SHA-256 was
`4e8e35625212c376a2fe949cb99dfa23ad45261a878df7b87f7b4b38e4cbea3d`.
The previous invocation also generated 50,546 WAT characters and a report.
The actual catalog command with `--package redux --json` validated those
15,199 bytes and reported runtime correctness as unverified, as expected.

The two binary and diagnostic comparisons and all three existing opaque-lane
controls passed. Type checking passed. This check gives no new verdict for
the large entries and makes no runtime throughput claim.
