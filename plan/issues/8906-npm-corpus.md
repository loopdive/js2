---
id: 8906
title: "npm corpus: 134 popular packages, 264 calls compared with Node on the Prepared path"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
feasibility: easy
reasoning_effort: medium
task_type: infrastructure
area: testing
language_feature: n/a
goal: npm-library-support
sprint: current
horizon: s
es_edition: n/a
related: [8054, 8802, 8815, 8825, 8856]
assignee: "ttraenkler/npm-corpus"
origin: "Project lead, 2026-12-24: fix the npm packages that do not compile or whose tests fail"
---

# #8906 — A corpus of npm packages in the repository

## Problem

#8815, #8825 and #8856 measured "114 npm packages, 286 calls". That corpus was never committed and is lost, so none of
their figures can be measured again. `benchmarks/results/npm-compat.json` covers 24 packages and takes hours.

## Implementation Plan

`scripts/npm-corpus/`:

| file | owns |
| --- | --- |
| `package.json`, `package-lock.json` | the pinned packages; no dependency of js2 itself |
| `packages.mjs` | a row per package: its import clause and the calls to compare |
| `install.mjs` | installs them into `.tmp/npm-corpus`, without install scripts |
| `program.mts` | the program of a row, its answers in Node, its module graph for the compiler |
| `run.mts` | the run: one JSONL row per package, resumable, `--compare` lists lost calls |
| `summary.mts` | the figures and the published rows; pure |

`run.mts --publish` writes `benchmarks/results/npm-sample-calls.json` for the website: per package `name`, `version`,
`outcome` (`matches`, `stops`, `wrong`, `refused`), `matched`, `total` and `error` (the first one, or null).

Reused: the pool, compile options, refusal and trap text of `scripts/ir-census`, the loader graph of #8815, `gapKind`. Every
call runs in an instance of its own, so one that stops does not hide the next.

Acceptance: a second run on one head gives the same verdicts; no second pool, resolver or list of compile options.

## Result

Main `93444e9a1`, 2026-12-24, 3 jobs on 4 cores, 5.6 minutes: **73 of 134 packages have every call right, 148 of 264
calls.** 35 packages are refused, 26 compile and stop on a call. No call gives a wrong value.

These packages and calls are not those of #8815, so the figures cannot be compared with its 54 of 114.

| cause | packages | where it is handled |
| --- | --- | --- |
| a function reads a `let`, `const` or class of a block before its declaration has run (`identifier … is not in scope`, `no exact AST-site plan`) | flat, json5, source-map-js, path-to-regexp, semver, braces, picomatch, micromatch, yargs-parser, marked, lru-cache (to be confirmed) | PR 8532 |
| a class read before its definition may have run (TDZ) | immer, yaml, zod | #8802, cause 3 |
| `Symbol` named in the program, and ToPrimitive of an object | lodash, lodash.isequal, lodash.merge | #8802, cause 2 |
| `new.target` in a program with `super(…)` | argparse | #8802, cause 5 |
| a Node module or `process` is missing | js-sha256, uuid, object-hash, picocolors, fill-range, fflate | Node's modules, #8802 |
| tagged template that is not a statement of its own | ansi-regex, strip-ansi, string-width, wrap-ansi, js-yaml | open |
| `Number.parseInt`, `Number.parseFloat` | color-convert, color-string, ansi-styles, dot-prop | #8928 |
| `super.member` in a class | entities, smol-toml, diff | open |
| a call through the value of a built-in | ini, json5, date-fns | open |
| a binding named `undefined` | is-regex, qs | open |
| `Number.prototype.toString(36)` of a fraction | redux | #7653, with #8928 |
| exports and default exports without a home or a plan | emoji-regex, he, eventemitter3, markdown-it, csv-parse, ramda | open |
| one package each | the others | open |
