---
id: 10042
title: "Website: edit and run the code snippets in place, and open them in the playground"
status: done
completed: 2026-12-27
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: medium
horizon: s
feasibility: high
reasoning_effort: low
task_type: feature
area: website
goal: maintainability
---

## Problem

The code on the website can only be read. Asked for on 2026-12-27: an "Open in
playground" button, and the editor (Monaco, as in the playground) in the page.

Measured on 94e41e066: of the homepage's 88 examples, two printed anything.
Most were fragments that print nothing, about 25 read names that don't exist
(`a + b`, `obj`), and several notes said that something doesn't work which does
(`Array.fromAsync`, `Math.sumPrecise`, `Iterator.concat`, Base64, Proxy traps).

## Implementation Plan

- `website/playground/snippets.ts` turns each `<pre data-snippet="name.js">`
  into a snippet with "Run", "Edit" and "Open in playground". A page opts in per
  block, so shell commands and Node.js scripts stay plain.
- `snippet-editor.ts` (Monaco) loads on the first edit, `snippet-worker.ts` (the
  compiler) on the first run. Neither is part of a page's first load.
- The worker keeps an endless loop away from the page; `snippet-runner.ts` ends
  it after 10 seconds.
- `program-link.ts` writes and reads `playground/#file=…&code=…`. The playground
  compiles a linked program, but runs it by itself only when the link is on the
  same site, because anybody can write such a link.
- Shared with the playground instead of copied: `mainAnswer` in
  `standalone-embedder.ts`, `monaco-cancellations.ts` out of `main.ts`.
- The homepage's examples become small programs that print, with the output in
  comments. Notes that the programs disprove are removed.
- The getting-started page becomes a Vite entry, so `build-pages.js` no longer
  copies it.

Acceptance: every snippet compiles, runs and prints what its comments say
(`tests/issue-10042-website-snippets.test.ts`); the pages load neither the
editor nor the compiler before they are used; no duplicate of playground code.

## Result

86 of the 88 homepage examples and three of the guide's blocks are editable. Not
editable: `import("./module")`, which needs a second file, and pattern matching,
which is no JavaScript yet.

Checked on the built site in Chromium, at 1280 pixels and as an iPhone 13.
First run: 1.8 s with the compiler served from the same computer, later ones
between 0.35 s and about 4 s. The Temporal example takes 15 s, because its whole
library is compiled with it. The compiler is about 7 MB compressed.

The test leaves the Temporal example out for its compile time; it was run by hand.

The Vite build takes about a minute longer, for the worker's own copy of the
compiler.
