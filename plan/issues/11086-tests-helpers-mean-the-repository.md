---
id: 11086
title: "Own tests: a helper package gets another copy of the package that is tested"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: medium
feasibility: easy
reasoning_effort: low
task_type: bug
area: test
goal: npm-library-support
sprint: Backlog
related: [11027, 11039, 11081]
---

# #11086 — the tests' helpers mean the repository by the package's name

## Problem

`ajv-formats` extends `ajv`, its peer dependency. The tests of all packages share one folder of dependencies, and there it
found the `ajv` that some other package had brought. Code pieces of that copy are of another class, so the tested `ajv`
wrote `undefined` in their place: 363 tests of `spec/json-schema.spec.ts` failed in Node and did not count (2027-01-02,
`tests/dogfood/own-tests/run.mjs --package ajv --native`, 7,339 of 7,712).

A second fault of the setup: the tests of `eslint-visitor-keys` never started. The regular expression that looks for
`"use strict"` behind the comments of a file can read two comments also as one, so its time doubles with each comment.

## Implementation Plan

`linkRepository` in `tests/dogfood/own-tests/checkout.mjs`: the repository is in its own `node_modules` under the package's
name, and beside it is a copy of each installed package that has it as a peer dependency. The list comes from the lockfile,
so there is no entry for a single package.

`withFirstLine` in `mocks.mjs`: a comment ends at its first end, in one way.

### Acceptance criteria

- The tests of `ajv` that use formats pass in Node.
- No package loses a test in Node.

## Result

Counted in Node on 2027-01-02 (`--native`): ajv 7,339 to 7,709, zod 2,572 to 2,812, `eslint-visitor-keys` from no result to
10. The other packages keep their counts; the ten whose count differs from the published page were counted with and
without the change on one machine. `@babel/parser` and `@anthropic-ai/sdk` were not counted again.

Test: `tests/issue-11027-npm-own-tests.test.ts`.
