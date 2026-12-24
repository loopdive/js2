---
id: 8921
title: "CLI: `-o <dir>` fails with a stack trace when the directory does not exist"
status: ready
sprint: current
created: 2026-12-24
updated: 2026-12-24
priority: low
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: cli
language_feature: n/a
goal: developer-experience
related: [2816, 8915]
origin: "Project lead, 2026-12-24: try compiled programs on Wasmtime and edge platforms and write down what works and what is missing (#8915)"
---

# #8921 — CLI: `-o <dir>` fails with a stack trace when the directory does not exist

## Problem

`js2wasm a.ts -o out` compiles, then stops with an uncaught `ENOENT` from
`writeFileSync` in `src/cli.ts` when `out` does not exist. The user sees a Node
stack trace. Seen 2026-12-24 at `93444e9a1`.

## Implementation Plan

Create the directory with `mkdirSync(outDir, { recursive: true })` before the
first write, in the one place that resolves `outDir`.

Acceptance: a missing nested directory is created; an existing file of that
name gives a one-line error.
