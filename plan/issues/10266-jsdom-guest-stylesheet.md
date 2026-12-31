---
id: 10266
title: "Supply the published jsdom default stylesheet to the guest filesystem"
status: done
created: 2026-12-28
updated: 2026-12-28
assignee: ttraenkler/codex
priority: high
reasoning_effort: medium
feasibility: medium
task_type: implementation
area: benchmarks
goal: npm-library-support
related: [10253, 10257]
sprint: current
---

## Implementation Plan

- In tests/dogfood/npm-compat-catalog.mjs extract just the default stylesheet
  from the verified jsdom 30.0.1 tarball. Give each guest one spelling of
  its path, relative to the project root of that probe.
- Select the entry root in tests/dogfood/npm-compat-catalog-harness.mjs.
  In tests/dogfood/npm-workload-harness.mjs honor setup files only for a
  workload that already opted into private storage. Both performance lanes
  already use setup.privateFs.
- Check all three call sites and both performance lanes with focused tests
  in tests/issue-10266-jsdom-guest-stylesheet.test.ts and resolve the real
  graphs separately. Keep the guest boundary and all packages unchanged.

## Verification

The Node 25.9.0 setup probes for jsdom 30.0.1 passed all seven focused
checks, including disabled storage, omitted settings and a workload with
an explicit guest file map. The published API workload returned 3. Both
generated performance drivers returned 3 for three native iterations, in
agreement with the native operation (dynamic seed 17).

On 2026-12-28 the resolved entry, workload and static driver used the same
11,707 bytes from the verified tarball. The entry resolves the file under
`/jsdom/browser/`, the drivers under `/package/lib/jsdom/browser/`. The
static driver included exactly one copy in the guest bootstrap.

This establishes the file mapping only. No full Wasm compilation or
speedup is claimed. Dependencies outside the package root retain their
existing path restrictions.
