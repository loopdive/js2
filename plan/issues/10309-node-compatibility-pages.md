---
id: 10309
title: "Resolve node:fs/promises in the Pages browser build"
status: done
assignee: ttraenkler/codex-node-compatibility-pages
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: high
horizon: s
feasibility: high
task_type: bugfix
area: website
goal: node-compatibility
sprint: current
related: [639, 10108, 10302]
---

# Build the Node compatibility page

## Problem

Pages runs 52240810168 and 52243465646 failed while bundling the compiler.
Vite applied the node:fs alias to the adapter's node:fs/promises import
and tried to open a file inside node-fs-stub.js.

## Implementation Plan

Resolve the more specific import first. Reuse the browser file stub and
reject the unsupported read explicitly. Leave the Node adapter unchanged.
Verify the production build includes the results section and CSV.

## Regression tests

`tests/issue-10108-browser-bundle.test.ts` exercises Vite's production
resolver and the file reader. It reproduced the invalid path before the
fix. The existing bundle test checks that the compiler loads in a browser.
