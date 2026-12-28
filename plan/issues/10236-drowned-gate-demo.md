---
id: 10236
title: "A demo page with a 3D game that changes while it runs"
status: done
sprint: current
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: website
goal: platform
related: [9919, 10099, 10223]
---

# `/demos/drowned-gate/`

A small 3D game that visitors change while they play. It shows that js2 is quick enough to be part of a running program:
a piece of the game is TypeScript, js2 compiles it to a WebAssembly module in the browser, and the module takes the
place of the old one between two frames.

## Implementation Plan

- `website/demos/drowned-gate/` is an entry of the website's Vite build, since its worker holds the compiler.
  - `pieces/*.ts`: the game at the start. `changes/*.ts`: seven changes that the page offers. Each piece has a `state`
    and `frame(dt)`; `kit.js` puts the drawing helpers in front and the exports behind it. No module has an import.
  - `compile.ts` is the one place that calls js2, for the worker, the build script and the test.
  - `game.js` runs the pieces in a worker and carries each state over by name and type. `live.js` compiles, swaps,
    takes back, and stops a piece that never ends.
  - `engine.js`, `shaders.js`, `shapes.js`, `tones.js`: a renderer with WebGL 2 and the sounds. Shapes, textures and
    sounds are made from formulas; the page loads no assets.
  - `assistant.js`: the page has no AI of its own. It copies a question with the rules and the running code, which
    the visitor gives to any assistant, and reads the answer that is pasted back.
- `scripts/drowned-gate/build.mts` compiles the first pieces with the optimizer into `builds/`, so the game starts
  while the compiler is still loading.
- Reuse: `src/runtime/value-bridge.ts` for texts. Nothing in `src/` changes.

## Acceptance criteria

- Every change that the page offers compiles without an import, keeps the state, and runs in the running game.
- A mistake names the line that the reader sees and leaves the game as it was. An endless loop is stopped.
- The committed modules belong to the committed pieces; the test compares their digests.
- One module per concern, and no second way to call the compiler.

## Result

Measured 2026-12-28 in Chromium in a cloud container with 4 cores: first picture 1.5 s after opening, compiler ready
after 7.3 s, a change 0.9 to 1.6 s. The container has no graphics processor, so the frame rate on a real one is not
measured here.

The bridge now also wraps exports that return an element of a list of numbers. Reading 4,410 numbers through it took
some 2.4 ms per frame for the ruins instead of 0.06 ms, so the page reads the lists from the exports themselves.
