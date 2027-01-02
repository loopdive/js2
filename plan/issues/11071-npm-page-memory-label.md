---
id: 11071
title: "Website: the npm page calls a build that ran out of memory \"Unsupported dynamic code\""
status: done
sprint: current
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bug
area: website
goal: npm-library-support
related: [11020, 11055]
---

# #11071: the npm page names the wrong reason for TypeScript, jsdom and webpack

## Problem

The report of 2027-01-02 04:38Z says for the three builds of these packages: "standalone-dynamic codegen was ended because it
left the machine less than 512 MB of memory". The page looked for `dynamic code` and found it in "dynamic codegen".

## Implementation Plan

In the one list of known failures (`FAILURES` in `website/components/npm-compat-data.js`), the entry for memory also knows this
message, and the entry for dynamic code only matches the two whole words.

## Result

The page says "Memory limit reached". Test: `tests/issue-10067-npm-coverage-view.test.ts`.
