---
id: 10331
title: "Run a WASI component on the demos site"
status: in-review
created: 2026-12-28
updated: 2026-12-28
priority: medium
feasibility: medium
reasoning_effort: high
goal: platform
sprint: current
related: [639, 9442]
---

## Implementation Plan

- Compile one TypeScript pixel generator with the public WASI command target and component option during the site build. Keep the original component for download and extract its WIT and browser bindings with jco.
- Add a page under `website/demos/component-model/` with the shared navigation and source highlighter. Send a visitor's input through WASI arguments and render the grid written to stdout. Make the raw output and interface inspectable.
- Link the demo from the home page and include it in the Vite website build. Verify the same program in a browser and Wasmtime, including repeated calls, Unicode arguments and a narrow viewport.

## Verification

The website builds a WASI 0.2 component and derives the other two downloads from the same core using the command planner. The browser runs the generated jco bindings with isolated arguments and a fresh output stream. The TypeScript and WIT views show the build inputs and the actual component interface.

The automated test checks the two components, the shared core and the 11 mirrored rows. The name belongs in `process.argv[2]` because the first two slots identify the runtime and the file. Changing the download name leaves the image intact.

Chrome and Wasmtime produced the same stdout for five distinct inputs, including Unicode and an apostrophe. Wasmtime 52 ran the 0.1, 0.2 and latest (0.3.3) downloads. The page was checked down to 320 CSS pixels.
