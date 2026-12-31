---
id: 10640
title: Keep the prototype walk out of common proxy checks
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: high
reasoning_effort: high
task_type: performance
area: compiler
goal: performance
related: [10584, 10443]
assignee: ttraenkler/codex-astra-proxy-links
---

## Reproduction

Wide property readers check for proxies even when no object has ever
had a proxy in its prototype chain. The direct answer takes one tag
test but the function also contains the loop for linked objects.

## Implementation

Use the registered function slot when installing wide records. Leave
the live link flag and the direct tag test in place. The other arm
starts with only the argument live. Give it the original local layout,
including its cursor, and keep early returns within that function.
Skip functions without the expected flag and tag check.

## Verification

The wide record fixture reads a proxy directly, installs it as a
prototype, removes it and exercises a revocable proxy. It checks the
output and counts calls to the test and the linked walk separately.
