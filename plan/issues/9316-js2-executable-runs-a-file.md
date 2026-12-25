---
id: 9316
title: "`js2 file.js`: one executable that runs a JavaScript file like any engine's command line"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: m
feasibility: medium
task_type: feature
area: cli
language_feature: tooling
goal: test262-conformance
sprint: current
related: [3284, 3599, 8635, 8705, 9177]
---

# One executable that runs a JavaScript file

External conformance runners such as test262.fyi start each engine as a command: a file in, output and an exit code out.
js2 only had `js2-test262`, which wants the test262 checkout, reads the test's metadata and judges the result itself.
The maintainer of test262.fyi declined that: engines run there as standalone command lines, without special cases.

## Implementation Plan

- `src/run/program-files.ts` reads a program from disk: the modules it links, and those an `import()` may load.
- `src/run/run-program.ts` compiles it on the IR path, runs it, prints its output, and reports an uncaught exception, a
  `SyntaxError`, or code the compiler does not support (which it never calls a `SyntaxError`) with exit code 1.
- `scripts/build-js2-executable.mjs` puts the started compiler into Node itself (single executable application with a
  startup snapshot, Node 25.5 or newer). The program knows nothing of test262: no metadata, no verdicts, no server.
- Reuse: the code that reads text and error kinds out of a finished module moves from two scripts to
  `src/shared/contracts/native-output.ts`; the plugin that inlines the realm libraries is shared with
  `scripts/build-test262-cli.mjs`.

Acceptance: `tests/issue-9316-run-program.test.ts`; the executable runs unchanged under test262.fyi's own runner; the
test262 scripts keep their verdicts.

## Result (2026-12-25, 4-core cloud container, Node 25.9, main 0bdbd0a56)

Seconds for one file with the assembled harness: 3.7 with a plain start, 2.4 as the executable, 1.2 in a process that has
compiled before (`Array.prototype.map`); 6.3 / 5.0 / 3.3 (`Promise.all`); 13.1 / 10.7 / 9.8 (`%TypedArray%.prototype.at`).
163 sampled files through test262.fyi's runner, three at a time: 122 pass, in 7.5 minutes. Of the files of `built-ins`,
`language`, `annexB` and `harness` that pass in CI, 16 fail there, all by its limit of 10 seconds, 14 of them `Temporal`.

The executable carries the declarations of the built-ins, which the compiler otherwise reads from the TypeScript package:
the first version only worked on a machine that had one. The build now runs a program away from the checkout. It also
stores what a first compile built, which saves another 0.2 to 0.7 seconds per start.

## Limits

- An uncaught error is named, but its message is not printed: the IR path exports the kinds only (`__exn_render_kind`).
- `Temporal` is compiled from its text in every run (15 to 36 s). The stored library of #8635 is the way out.
- `$262.agent` and a second realm need support from the host.
- What a program prints appears when it has ended.
