---
id: 10341
title: "Edit Python and JavaScript 3D scenes live in the playground and add source files"
status: done
sprint: current
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: high
horizon: s
feasibility: medium
task_type: feature
area: website
language_feature: python
goal: platform
related: [9877, 9919, 10217]
---

## Implementation Plan

The Python demo animates Swarm, Planets and Waves on its own page. The playground currently clears the generated
files on the first keystroke, waits for Run and cannot show these frames or add a source file.

- Register the original scene sources and their JavaScript equivalents in `website/playground/examples.ts`. Reuse the
  demo's camera, renderer and worker for Preview. Check actual positions and labels from compiled modules.
- In `website/playground/main.ts` and `program.ts`, rebuild after one second of inactivity. Reuse the compiler and
  unchanged files. Only the latest edit may publish output. Keep the last working scene during edits and stop it
  when leaving. Manual Run must stay immediate.
- Offer New file in the editor. Keep the entry and unsaved content, validate names, open the new model and build
  imported files with the program.
- Exercise the scenes, edits, failed builds and multi-file imports in tests and check the visible preview in a browser.

## Result

The Python and JavaScript folders each offer Swarm, Planets and Waves. The playground loads the original Python
files and the editable JavaScript programs, compiles them to Wasm and feeds their frames to the same player and
camera as the demo page. Where WebGPU is unavailable or the device stops, a canvas draws the same frame data.

Live is on by default. After one second without an edit, the worker gets the changed files and the current file
list. It reuses the compiler and compiled runtime libraries where supported. The compiler still links the program
as a unit. Run can reuse a finished build. A newer edit invalidates outstanding work, and a failed scene edit
leaves the previous animation running. Links with external source text still wait for Run before executing.

New file adds a model beside the entry without replacing existing edits. Set entry starts the program from the
selected source. The Node examples keep their ready-made modules and accept additional input files.

The scene tests compare the six compiled programs after 60 frames, including positions, colours and label texts.
The editing tests cover timing, superseded builds, backend changes, imports, file removal and name validation.
In Chromium, editing the wave height changed the displayed crest. A syntax error left the scene moving, and
fixing it restored the update. Editing a new imported file changed the console output from 73 to 38.
