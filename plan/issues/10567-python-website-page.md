---
id: 10567
title: "Website: a page about the Python compiler at /python/, in the style of the homepage"
status: done
sprint: current
created: 2026-12-30
updated: 2026-12-30
completed: 2026-12-30
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: feature
area: website, benchmarks
language_feature: python
goal: npm-library-support
related: [10063, 10086, 10103, 10323]
---

# #10567: a page about the Python compiler

## Problem

The project lead on 2026-12-30: the website should have a page about the Python compiler under `/python`, similar to the
homepage, with benchmarks (native included), a section on the speed against CPython, Python's official test suite with the
homepage's circle and all its cases, why Python (speed, sandbox, integration with JavaScript), the PyTorch and transformer
demos, and what the Python demo pages show. So far only demo pages mention Python.

## Implementation Plan

- `website/python/` is a page of the Vite build. The look and the moving parts of the homepage leave `website/index.html` for
  `website/components/landing.css` and `landing.js`, which both pages load.
- The demos stay where they are and become parts that both their own page and `/python/` show: `parts.js` of
  `demos/python-import/`, `SceneDemo` of `demos/python-scene/scene-demo.js`, `spiralNotebook` of
  `demos/notebook/notebook-page.ts`. Their workers with a compiler start when they are used or come into view.
- `scripts/python-benchmarks/` compiles nine small programs for WasmGC, linear memory and this machine, and times them
  against CPython 3.14. `<benchmark-speeds>` shows them as one more series, relative to CPython.
- `scripts/cpython-results.mjs` turns the reports of `pnpm run test:cpython` (#10323) and the list of all cases, which regular
  Python makes, into the file that the page shows with `<t262-donut>`.

Acceptance criteria:

- [x] The page says that the official tests measure the embedded interpreter and not compiled Python. The rate covers all
      cases of the suite, those of skipped modules included.
- [x] Slower results stay in: counting words is slower than CPython.
- [x] The homepage looks the same as before at 1440, 1000, 800 and 390 pixels, but for its links to the new page.
- [x] Quality: no second copy of the homepage's styles or scripts, of a demo, nor of the CPython timing.

## Result

Measured 2026-12-30 on `fa9c52513`, Node 22.24.0, 4 cores at 2.1 GHz.

CPython 3.14.6's suite in WebAssembly, unchanged, 300 seconds for each module, without the C test modules: 492 modules, of
which 123 pass with all cases, 191 pass with some cases skipped, 167 are skipped as a whole and 11 have failures or errors.
28,597 of all 50,977 cases pass (56.1 %), 224 fail, and the others are skipped or in a module that is. No module ran out of
time. 21 modules, most of them for other systems, have no cases on Linux either and are not in the total.

Compiled Python against CPython, warm: WasmGC from 57 times as fast (n-body) to 0.75 times (counting words), linear memory 40
to 0.52 times, native 54 to 1.0 times. With each target eight of nine programs are at least 1.8 times as fast.

`docs/python-page.md` says how the figures are taken.

The logo on the page reads Py² (project lead, 2026-12-30): `py2logo-white.svg` and `py2logo.svg`, siblings of the JS² files.
`<site-nav logo="…">` takes the file.

Safari (project lead, 2026-12-30): "Run all cells" ended with "the module 'torch.nn' is not supported". The worker's chunks
imported the worker's own script, which Safari loads a second time, so `instanceof PythonCompileError` compared two copies of
the class and the staged evaluation never started. `workerScriptAlone` puts the compiler into a chunk of its own. With the
worker's script under a second address, Chromium showed the same error before the change and trains after it.

The scene stayed empty in Safari on the project lead's iPhone (2026-12-30): a device, but `getContext("webgpu")` was null; why
is not known. `SceneView.open` now falls back to `CanvasRenderer` by itself, which only the playground did before, and a line
under the picture says so. With that failure forced in Chromium the three scenes run at 25 to 60 frames per second.

Pass rate over time (project lead, 2026-12-30: the homepage's graph is missing). No history was kept, so the suite ran again
on earlier commits of main, with the settings above and no module out of time. It starts at `4b8c3a414` (2026-12-28), where
js2 could first run it, with 26,573 of 50,858 cases (52.2 %). `7c947d443` passes 29,128 of 51,007 (57.1 %), and the page now
shows that run. The new failures there are in modules that were skipped before (subinterpreters) or got new cases (time
zones). `cpython-history.json` has all points; the graph is the homepage's `<trend-chart>` with its `t262BuildHistoryPoints`.

A scene rests while it is out of view (project lead, 2026-12-30): `ScenePlayer.play` asks the program for no frame then, but
for the first one of a new version. In the built site the count of frames stays the same while the page is at its top.
