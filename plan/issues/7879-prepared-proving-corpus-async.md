---
id: 7879
title: "Add async programs to the Prepared proving corpus"
status: ready
sprint: Backlog
created: 2026-12-06
updated: 2026-12-06
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: test
area: ir
language_feature: async-functions
goal: ir-full-coverage
assignee: "ttraenkler/L7704"
related: [7872, 7873, 3527]
---

# Add async programs to the Prepared proving corpus

Found while planning #7872 (2026-12-06). `check:prepared-bytes` (`scripts/prepared-byte-identity.mts`) compiles every
program of `tests/fixtures/prepared-proving-programs.json`, 805 on main `e327ab41`. None of them uses `async` or
`await`. So the prepared async frame engine (`runtime/wasmgc/async/prepared-async-frame-engine.ts`) and its adapter
are outside the byte-identity gate. #7872 and #7873 had to add their own engine-output A/B harness to prove byte
identity.

## Implementation Plan

To be detailed when picked up:
- Find the async shapes the Prepared path compiles today, on gc (host frames) and on standalone. Standalone async
  frames are refused today (#7858), so the standalone shapes are refusal cases.
- Add those programs to the corpus as fixtures, so the gate reaches the host frame engine and pins the standalone
  refusals.
- `prepared-byte-identity.mts` compares two trees and commits no hash, so adding the fixtures is the whole change.

**Acceptance:**
- `check:prepared-bytes` compiles at least one program per frame terminator kind (`resolve`, `goto`, `branch`,
  `suspend`) on the host frame path;
- the gate stays green on main.
