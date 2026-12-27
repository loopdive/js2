---
id: 9919
title: "A page with a 3D scene in Python that is edited while it runs"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: website
language_feature: python
goal: platform
related: [9491, 9604, 9877]
---

# `/demos/python-scene/`

One page that shows several things of js2 at once: the compiler runs in the browser, it compiles Python, the result is
fast enough for thousands of objects per frame, and it is so quick that a running program can be edited. Visitors change
the Python of a 3D scene; the page compiles it at every keystroke and swaps the new version in without starting over.
Nothing is recorded or prepared on a server.

## Implementation Plan

- `src/frontend/python/builtins.ts`: a module of the library has functions and constants. New are `math.sin`, `cos`,
  `tan`, `atan`, `atan2` and `pi`, `tau`, `e`, `inf`, `nan`. `memberOfLibrary` in `lower-expression.ts` finds both kinds.
- `src/shared/contracts/native-output.ts`: `reportedText` splits a program's output from the exception that ended it.
  Until now `python-program.ts` did this itself; the page needs it too.
- `website/demos/python-scene/` is an entry of the playground's Vite build, because its worker holds the compiler:
  - `scenes.js` and `program/*.py`: three scenes in plain Python. A scene has the list `things`, may have `labels`, and
    has `update(time, step)`.
  - `reader.js` adds functions to the Python through which the page reads the list. The module has no imports.
  - `live-program.js` compiles in one worker and runs each version in a worker of its own, so that an endless loop
    cannot stop the page. Before a swap it takes places and speeds from the old version and gives them to the new one.
  - `scene-program.js` starts a version, runs a frame and reads it; `renderer.js` and `shaders.js` draw it with WebGPU;
    `scene-view.js` holds the canvas, the pointer and the HTML texts over the picture.
- `website/public/shared/code-editor.js`: an editor as an element, for this and other demo pages.
- Duplicate removed: the row of buttons with one choice moves from the page `/demos/edge/` to `shared/demo.js`.

## Acceptance criteria

- The scenes are plain Python: CPython runs the same files, and after 60 frames both have the things at the same places.
- Every edit that the page offers compiles and runs.
- An edit keeps the places and speeds. Text that does not compile leaves the old version running.
- An endless loop and an exception are reported, and the next edit goes on.
- The page says how long the last edit really took.

## Result

Measured 2026-12-27 in a cloud container with 4 cores and no graphics processor.

From an edit to the picture, Chromium with WebGPU in software, page warm, 13 edits after the first: 150 to 590 ms, of
which compiling 117 to 256 ms. The first edit took 763 ms. The page shows this time for each edit.

One `update()`, median of 300 frames, the same files in CPython 3.13.18 and compiled by js2 in Node 22:

| Scene   | CPython | js2     |
| ------- | ------- | ------- |
| Swarm   | 4.15 ms | 0.19 ms |
| Planets | 1.05 ms | 0.27 ms |
| Waves   | 2.5 ms  | 0.42 ms |

Not checked here: a real graphics processor. The WebGPU canvas of the container's Chromium loses its device, so the
pictures were drawn into a texture and read back.

Limits: the page's Python has no `import` of other files, no dictionaries and no inheritance (#9491). A new field of a
class that is not a place or a speed starts at its first value after an edit.
