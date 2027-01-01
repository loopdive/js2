---
id: 11002
title: "Read and copy globals in Node vm sandboxes using their own realm"
status: in-progress
assignee: ttraenkler/codex
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
task_type: feature
area: stdlib
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10064, 10245, 10475]
---

## Problem

The Node test `parallel/test-vm-proxies.js` needs a context's own
constructor when the sandbox does not supply one, and the original
constructor when it does. The standalone vm planner currently refuses
assignments through `this` and identifier reads of intrinsic names on
a reusable sandbox.

## Implementation Plan

Use the existing context-to-realm association. Resolve identifiers against
the sandbox before the context's own global. Keep resolution independent
of the importing module and honor the completion value of an assignment.
Exercise multiple contexts, reads and writes, injected constructors and
refusal of unsupported scripts. Compare the original test with the native
Node version pinned by the test runner.

## Verification

`tests/issue-10064-vm-new-context.test.ts` exercises separate realms,
the same sandbox across calls, an injected Proxy, a getter returning
undefined and a setter. It also checks refusal of computed keys, caller
bindings, unrelated receivers and global-object replacement.

The four vm suites (10064, 10245, 10475 and 10762) passed all 58 tests,
including WASI and linear programs. At Node v24.24.0, the unchanged
`parallel/test-vm-proxies.js` passed natively. The baseline graph listed
`vm` as missing. With the new resolution it compiled and passed on
standalone WasmGC with no missing, conditional or unverified entries.
The planner still requires literal Script text and statically named
properties. It never evaluates arbitrary strings in the host.
