---
id: 9937
title: "The PyTorch and TypeScript notebook as a Mac app"
status: done
completed: 2026-12-27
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

## Results (2026-12-27)

- On a Mac with macOS 27.3 (arm64), Swift 6.4.4 and Safari 27.3: `main.swift` compiles as it is, the app has 1.4 MB,
  60 kB of them the program, and trains the 1,251 parameters on WebGPU. Up to step 500 it prints the losses of PyTorch.
- That run finished with a loss of 0.0013 and 100 % of the points right. It stood still for most of an hour after step
  500 while the screen was locked; WebKit probably pauses the page of a window that nobody sees, which is not proven.
- A second run on the same Mac, in a visible window, took 2.0 s for all 600 steps, drawing included, with the same
  final loss. The 3,314.7 s that the first run showed include the pause.
- The app's page in Chromium trains to the end: 27.4 s on a software driver of WebGPU, 8.3 to 11.7 s on the processor. With
  PyTorch's compiled kernels (#9905) its page has 1.5 MB; that build has not run on a Mac.
- `tests/issue-9937-notebook-app.test.ts` builds the bundle and checks its two modules. CI has no Mac, so nothing there
  compiles or opens the window.
