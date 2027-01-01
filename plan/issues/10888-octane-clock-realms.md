---
id: 10888
title: Compare the Octane clock selector in matching script realms
status: done
sprint: current
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
assignee: ttraenkler/codex
priority: medium
horizon: s
feasibility: easy
task_type: bugfix
area: ir
goal: npm-library-support
related: [7909, 8154, 9257, 10695]
---

## Problem

The Octane header test failed on de2e914a9586 at line 38. A script-level
`var performance` keeps the supplied clock (#10695). The fresh Node VM
used by the test had no clock. Its header selected `Date.now` while
Standalone and Node's main realm kept `performance.now`. On Node 25.9.0
only the fifth output item differed, the identity comparison of the two
functions. The failure reproduced with and without the masked probes
from #10880.

## Implementation Plan

Separate the global header from the fallback. Run the header against
Node's main realm in a subprocess. Compare the type of the original
clock, whether the same function survived, and whether it is `Date.now`.
Use a separate empty clock for the fallback in a fresh realm. Keep name,
length, identity, call and wrong-answer checks. Preserve the compiler,
realm libraries and timer policy.

## Verification

`tests/issue-7909-octane-base-js-prepared.test.ts` passed four of five
tests on unmodified main and six of six after splitting the cases.
Both clock cases use `agreesWithNode` with the negative control enabled.
Run together with `tests/issue-10695-old-script-headers.test.ts` to check
the global binding separately.
