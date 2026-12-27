---
id: 9981
title: "Let plain Node load the npm report merger with the current parser"
status: done
sprint: current
created: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ci
goal: npm-library-support
related: [9578, 9863]
---

# Let plain Node load the npm report merger with the current parser

On `be71ba27777f`, Node 25.9.0 fails with `ERR_MODULE_NOT_FOUND` for
`src/frontend/typescript-names.js` before the npm report merger can even
check its arguments. The [promotion job](../../.github/workflows/npm-compat-promote.yml)
runs the script from source. Its dependency on the edition classifier
reaches a compiled-file import in the TypeScript namespace wrapper.

The [last successful merge of 24 reports](https://github.com/loopdive/js2/actions/runs/52023226152/job/160917639059)
used `19559ff71f13`, before the parser change. The
[run on the affected revision](https://github.com/loopdive/js2/actions/runs/52054180571/job/160951979922)
skipped measurement while the promotion PR was open. The failure is reproduced locally.

## Implementation Plan

- Import the namespace behind the wrapper directly from its TypeScript source in
  [the edition classifier](../../scripts/lib/es-edition.mjs). Keep the same
  parser, edition rules, workflow and compiler build.
- In [the plain Node checks](../../tests/es-edition-plain-node-import.test.ts)
  clear inherited loader options and run the actual merge CLI without arguments.
  Require its usage error before any report is read or written.
- Compare classification output across the change and run the classifier,
  CLI and partial aggregation tests with one worker. Leave published data untouched.

## Verification on 2026-12-27

Both subprocess checks failed on the original import. With the shared
`typescript-names.ts` namespace, plain Node 25.9.0 loads the classifier and
the real CLI exits 1 with its usage message when no directory is supplied.
The compiler boundary inventory covers `src/`, which stays unchanged.

All 42 tests passed with one Vitest worker across
`tests/es-edition-plain-node-import.test.ts` (2),
`tests/es-edition-classifier.test.ts` (23) and
`tests/npm-compat-partials.test.ts` (17).

For a separate comparison, run `classifySource` on each sorted filename in
`tests/dogfood` matching `/(-suite|harness)\.mjs$/`. All 63 files parsed.
The original classifier with `--import tsx` and the updated classifier both
with and without that loader returned byte-identical JSON for the list of
`[filename, classification]` pairs. SHA-256 was
`8ef2de14f585e5f37ce8d48d33a73da0545298e1128ae5d1692e3be4fa0f2027`.
The counts were 33 ES2020, 26 ES2021 and 4 ES2022. These are harness and
suite sources. No package compile or publication was run for this check.
