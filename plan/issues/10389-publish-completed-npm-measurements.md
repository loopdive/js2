---
id: 10389
title: "Publish completed npm measurements while the first snapshot is in the queue"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-29
sprint: current
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ci
goal: npm-library-support
related: [3988, 4130, 9578, 9739]
---

## Evidence

In [run 52258426522](https://github.com/loopdive/js2/actions/runs/52258426522)
the slow coordinator assembled 17 fresh package rows at 09:30 UTC. At
10:43 UTC the fast coordinator assembled 77. An open promotion PR prevents
a second push, so the remaining 60 rows never reached the site through that
run. The TypeScript runner lost contact and supplied no report. Its prior
measurement must keep its timestamp and stay marked stale.

## Implementation Plan

- Leave the two independent publications and the queued branch untouched.
  On a Pages build, read the validated npm artifacts from the same
  repository's main history. Check the coordinator that produced each
  artifact, since a single worker can fail in a usable run.
- Use the existing npm aggregation, history and promotion validation.
  Prefer the most recent measurement per package. A partially completed
  run must not erase the other lane's results or date them anew.
- Replay the two artifacts, a later partial snapshot and a repeated deploy.
  Test unrelated revisions, unsuccessful coordinators, absent data,
  incompatible catalogs and malformed measurements. Keep all generated
  files out of the PR.

## Verification

A local Pages replay with GitHub artifacts 18037013094 and 18043220986
from the same run verified 78 package rows and 113 speed entries. The
second report included 77 fresh rows. It measured dynamic ansi-regex at
1.122× Node, whereas the first report retained the old 0.045×. TypeScript
kept its 27 December 18:49 UTC measurement. The Pages build reads the
latest completed coordinator in each lane. It preserves any newer row
from the checkout and does not invent a date when carrying it forward.

The seven focused suites passed 87 tests. The 13 checks in
`tests/npm-compat-site-measurements.test.ts` cover selection, publication
and history. Both pending Pages changes (the benchmark
publisher and playground preview) applied cleanly to the edited workflow.
No workflow or queue was triggered by the replay. Publication still needs
the PR to land and Pages to rebuild.

## Restore the assembly command on 2026-12-29

The shared snapshot writer creates the output directories. The command
still creates the input directory before listing worker reports. Its
missing `mkdirSync` import stopped both coordinators before they could
read the first package in runs [52357331958](https://github.com/loopdive/js2/actions/runs/52357331958)
and [52385377141](https://github.com/loopdive/js2/actions/runs/52385377141).

Restored the import. The new regression in
`tests/es-edition-plain-node-import.test.ts` runs the CLI under plain Node
with a real input directory and validates the three reports and public
copies in an isolated output tree. It reproduced the ReferenceError
before the fix. All 80 tests in seven focused suites now pass.

Replaying the 77 worker reports from the second run on its measured
revision `2af4f9138a` passed the coordinator and promotion checks.
The snapshot contains 78 packages and 180 timings, including 60 native
results. TypeScript retains its previous date and is marked stale.
The replay stays local. CI publishes the next measured snapshot.
