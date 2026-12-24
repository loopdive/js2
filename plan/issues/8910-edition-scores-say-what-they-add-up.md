---
id: 8910
title: "The site says what an edition score adds up, and the guides match the compiler"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
feasibility: easy
reasoning_effort: low
task_type: documentation
area: website
goal: developer-experience
sprint: current
horizon: s
es_edition: n/a
related: [3458, 7656, 8057, 8089, 8110]
origin: "2026-12-24: the ES2026 figure, 79.5 %, was read as ES2026 alone, which was 215 of 4,921"
---
# #8910 — Edition scores say what they add up; the guides match the compiler

## Problem

- Selecting ES2026 on the homepage or the Test262 report shows the sum of every
  edition up to ES2026 under the caption "ECMAScript 2026".
- The getting-started guide (`docs/` and `website/`), `docs/cli.md` and parts of
  the README and homepage describe the JS-host mode that left main with #8057.
  Following the guide fails: `add.imports.js` imports a package the guide never
  installs (measured with 0.71.0 from npm and with a pack of main `93444e9a1`).

## Implementation Plan

- `website/components/t262-charts.js` owns the caption and the line under the
  edition slider for both pages, so the wording changes there only:
  `t262ConformanceCaptionMain` and the new `t262EditionScopeCopy`. The slider's
  "overall" scope no longer carries the caption of the latest edition.
- Rewrite the guide around `--target standalone` and `--target wasi`. Every step
  has to work with 0.71.0 from npm and with main.
- Correct the README, the CLI reference and the homepage statements that name the
  removed mode.
- Tests compile the guide's own code blocks and compare the website page with the
  Markdown file.

## Acceptance criteria

- The ES2026 view names the sum and shows ES2026 on its own.
- Every command and code block in the guide runs.
- `tests/issue-8910-*.test.ts` pass.

## Result

All steps of the guide ran with 0.71.0 from npm and with main `93444e9a1` in Node
22.24: `add` returns 5, and `hello` prints both lines under `node:wasi`. The
Wasmtime command was not run here; it is the one the CLI prints.
