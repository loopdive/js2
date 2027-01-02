---
id: 11098
title: "Own tests: a dependency finds the published package beside the tested repository"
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
related: [11027, 11069, 11086]
---

# #11098 — one copy of the package under test

## Problem

The repository under test got links to its dependencies, which are installed beside the published package. By that
package's name they find the published one, and not the repository (#11086 had the same for the tests' helpers). `ajv`
loads texts with `require-from-string`; for `require("ajv/dist/runtime/timestamp")` in such a text js2 then sees two modules and refuses, as
it cannot know which one is meant (#11069). 19 of the 1,409 tests in ajv's files named `jtd` failed so (2027-01-02, main at b974d1fd3 and
later, `tests/dogfood/own-tests/run.mjs --package ajv --only jtd`).

## Implementation Plan

- `tests/dogfood/own-tests/checkout.mjs`, `copyDependencies` in place of `linkDependencies`: copies of the dependencies. What
  these need in turn is linked to its installed place, so each still finds the version it was installed with.

### Acceptance criteria

- A dependency finds the repository by the package's name.
- The other packages count as many tests in Node as before.

## Result

Test: `tests/issue-11027-npm-own-tests.test.ts` ("gives the repository copies of its dependencies").
ajv's files named `jtd` compiled: 1,377 of 1,409 after, the 32 left wait for #11089. In Node 18 packages with dependencies
count as many tests as before.
