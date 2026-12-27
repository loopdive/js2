---
id: 9937
title: "The PyTorch and TypeScript notebook as a Mac app"
status: in-progress
created: 2026-12-27
updated: 2026-12-27
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: feature
area: examples
language_feature: python
goal: ir-full-coverage
related: [9916, 9917]
---

# #9937 — The PyTorch and TypeScript notebook as a Mac app

The notebook of #9917 as a native app from the same source, without the compiler in it.

## Implementation Plan

- `examples/notebook-app/`: `main.swift` is a window with a `WKWebView`; `window.ts` runs the module with the page's own
  `program-host.ts`; `build.mts` compiles the notebook's files with and without WebGPU and makes the bundle.
- `website/playground/browser-device.ts`: the graphics processor of a browser, which the playground, the notebook page
  and the app ask for. The page had a copy.

Acceptance: the app trains on the graphics processor of a Mac, draws while it does, and prints the text of the page.
