---
id: 9538
title: "Example: a watched folder feeds chained Wasm modules, with the language model outside of them"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: feature
area: docs
language_feature: n/a
goal: platform
related: [8919, 9447]
origin: "Project lead, 2026-12-25: a proof of concept for agent pipelines built from Wasm modules, some of which work with a language model"
---

# #9538 — Example: a watched folder feeds chained Wasm modules, with the language model outside of them

## Problem

Nothing in the repository shows what a compiled module without imports is good for in an automation: code of others in a
chain, with rights given from outside and with steps that need a language model.

## Implementation Plan

1. One contract for every module: `handle({ value, answer })` returns `{ value }` or `{ ask }`. No imports; the host asks
   the model and calls again.
2. `examples/document-pipeline/host/` runs a pipeline and knows no platform. Node (`host/node/`) and the browser (`page/`)
   only bring how a thread starts, where files come from and who the model is.
3. The pipeline, the catalog of modules and the shapes of their values are JSON files, checked before a run.
4. Two hostile modules prove the walls: one looks for the host, one never returns.
5. The page is made of web components with one contract, `value` in and a `value` event out.

Acceptance: `tests/issue-9538.test.ts` runs the watcher with a local chat completions server, repeats the run without a
model, and covers the hostile modules, a module with an import and a pipeline that does not fit. No change under `src/`.

## Result

As planned. Figures and limits are in the example's README. The compiled `check-invoice` takes 0.6 ms with a new instance
per call against 0.002 ms as plain JavaScript (Node 22, 2026-12-25), so the example argues with the walls, not with speed.
