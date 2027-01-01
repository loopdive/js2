---
id: 10948
title: Exercise executed shared write errors on the packed emitter
status: in-review
created: 2027-01-01
updated: 2027-01-01
assignee: ttraenkler/codex
priority: high
feasibility: easy
task_type: test
goal: performance
area: codegen
related: [8094, 9768]
---

## Problem

The test reads function bodies directly from the emitter input even when
those bodies are still packed. Unpacking alone leaves the test looking
for an outlined error arm on ordinary named writes. Those now share
a helper in the IR before the backend can outline the arm.

## Implementation Plan

Use the existing emitted-module helpers for inspection and cloning.
Keep the ordinary strict and sloppy cases, including setters and reentry.
Exercise length on both strict callers as well. A string owns this key,
so it is excluded from the early named write helper. Require one direct
call to the same backend helper in each caller and trap that helper in
an isolated copy to demonstrate it runs.

## Verification

The previous test failed before inspecting the first packed body on
7455e1737031. A version that only unpacked the module found no cold call.
The revised fixture agrees with a fresh Node realm and the modified
module traps. All 53 cases across the four focused suites passed under
Node 25.9.0 with allocation verification enabled.
