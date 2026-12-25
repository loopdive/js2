---
id: 9087
title: "Node's own `url` over a parser of the URL Standard"
status: done
assignee: ttraenkler/claude-node-path
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: medium
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: feature
area: tooling
language_feature: node-builtins
goal: node-compatibility
sprint: current
parent: 9038
related: [8802, 8918, 9079, 9084]
---

# #9087 — `require("url")`

## Problem

`url` stands in 171 files of the packages this repository installs (#9038). Node parses a URL in C++ (Ada), so the module
needs a parser under it, and five small bindings that its other files take when they load. js2 had none of them, and its own
stand-in for `internal/url` answers only `isURL`.

## Implementation Plan

- `runtime/bindings/url.js`: the states of the URL Standard, one function for each part of a URL; `parse`, `canParse`,
  `update` (the setters), `format`, `pathToFileURL`, `getOrigin`, `domainToASCII`, and the offsets Node's `URL` reads.
- `encoding_binding` (`toASCII`, by the same parser), `errors`, `process_methods`, `symbols`, `messaging`,
  `diagnostics_channel`, `url_pattern`: what the files read when they load; everything else throws by name.
- `lib-source.mts`: a program that holds the public `url` gets Node's `internal/url`; any other one keeps the stand-in, so
  `path` and `util` do not grow.

**Not included, throws by name:** a host with a character outside ASCII or a label in Punycode (`xn--`). It needs the table
of UTS #46. `URLPattern` too.

**Known difference:** a js2 program cannot tell which file called a function, so `url.parse` warns (DEP0169) also where
only a package calls it.

## Measured

2026-12-24, the binding beside Node's own (`internalBinding('url')` of Node 24.24.0, Ada 4.0.0), random URLs, bases,
setters, formats and file paths: 1.17 million comparisons of the text and the offsets, none different; 1.7 percent asked for
a host outside ASCII. Node 22 and 25 carry an older Ada that departs from the Standard in some setters. A sample program
over `URL`, `URLSearchParams`, `url.parse`, `url.resolve`, `fileURLToPath` and `pathToFileURL` prints what Node prints, when
Node runs it over js2's bindings.

## Acceptance criteria

- `tests/issue-8802-node-lib-modules.test.ts` compares parsing and offsets with the `URL` of the Node that runs it, and
  setters with the answers of Node 24.
- A program without `url` has the same text as before.
- Quality: no text of Node is written again; one file for each binding.
