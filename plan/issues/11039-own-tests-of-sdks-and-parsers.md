---
id: 11039
title: "Own tests of the Claude and Codex SDKs, ajv, zod, Babel and color-name"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
feasibility: medium
reasoning_effort: medium
task_type: feature
area: npm-compat
goal: npm-library-support
sprint: Backlog
parent: 11027
---

# #11039 — Own tests of the Claude and Codex SDKs, ajv, zod, Babel and color-name

## Problem

The runner of [#11027](11027-npm-own-tests.md) has no pin for packages whose tests use Jest, Vitest's fake timers and
table tests, whose repository has many packages, or whose tests are generated. These are `@anthropic-ai/sdk`,
`@openai/codex-sdk`, `ajv`, `zod`, `react-is`, `@babel/parser`, `@babel/types` and `color-name`. A file that fails
while it loads stops the whole program: each half is then compiled again, which takes minutes for a large package.

## Implementation Plan

- A pin names `folders`, `submodules`, a `setup` module, the repository's own script that writes tests (`prepare`) and
  the `compilerOptions` of the package's test run. All of it is data, and the repository's own files.
- `frameworks/`: Jest next to Vitest. Both collect a file's suites first (`collector.js`) and share the modifiers of
  `mocha.js`. `vi.js` has one fake clock for both, whose steps the plain and the async functions share.
- `loadFile` of the registry runs each test file by `import()`. What the file or a suite of it throws costs only that
  file. It replaces the generated files that announced each test file. It needs
  [#11038](11038-import-calls-in-projects.md).
- `runInParts`: a program without a result is split at the files that the error names, or that other tests disturb in
  Node, and in halves only where nothing is named.
- A package's own dependencies are the versions that its release asks for (`copyDependencies`), not those of the tests.
- The shared `expect` gets every matcher behind `resolves` and `rejects`, and holds an error snapshot to the whole text.
- js2 compiles the tests with `prefer: "quick-build"`: they measure answers, not speed.

### Acceptance criteria

- No code for a single package, and no test left out because js2 fails it.
- The counts in Node of the packages that were there before do not fall, or the reason is written here.

## Result

Tests that run in Node and count, 2027-01-02:

| Package             | Tests                      |
| ------------------- | -------------------------- |
| `@babel/parser`     | 24,392                     |
| `ajv`               | 7,339                      |
| `@babel/types`      | 6,187                      |
| `@anthropic-ai/sdk` | 5,777                      |
| `zod`               | 2,572                      |
| `@openai/codex-sdk` | 4                          |
| `color-name`        | 1                          |
| `lru-cache`         | 537, 515 in #11029         |
| `minimatch`         | 521, 501 in #11029         |

The counts of the other packages are those of #11029 or a few higher. Compiled by js2 (standalone WasmGC): `color-name`
passes 1 of 1, and `packages/babel-types/test/misc.js` 12 of 12. The 75 test files of `ajv` build as one program in under
seven minutes; 56 tests pass and 7,279 fail because js2 gives a TypeScript file that Node runs as CommonJS no `require`.
The other new packages are not measured yet.

## Still open

- `react-is` has no score: each of its tests calls `gate`, which only React's own test environment defines.
- `@openai/codex-sdk`: 40 of 44 tests need `jest.mock`, or start the Codex program.
- `esbuild` has no pin: each of its tests starts the program written in Go.
- `@babel/types` compiled by js2 stops where it starts: `require` of a JSON file whose path is computed.
- Each test of `@anthropic-ai/sdk` imports the whole SDK, which js2 does not compile within ten minutes.
- A file that uses Node's `vm` in a way that js2 does not know by name is refused, and its tests count as failed.

Test: `tests/issue-11027-npm-own-tests.test.ts`.
