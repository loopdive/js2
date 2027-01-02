---
id: 11074
title: "npm page: list only the packages with a chosen result"
status: done
sprint: current
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: feature
area: website
goal: npm-library-support
related: [11020, 11024]
---

# #11074: filters by result

## Problem

The project lead on 2027-01-02: "Allow shortlisting packages that compile, pass, or match respectively the negative (don't
compile pass match) by category." The page counted these three results above the table, and the packages behind a count
could not be listed.

## Implementation Plan

- `npm-compat-data.js`: `RESULTS`, each result with its label and its predicate. The buttons, the filter and the totals use
  the same ones, so a count and its list agree. A package is listed by its main tests, its own or sample inputs, so these
  results are one choice. Without a score it is under "No result", not among the failures.
- `npm-compat-chart.js`: `CHOICES`, every row of buttons of the page with its name, labels and default. It replaces the code
  that read, wrote and drew the order alone. Each choice is in the address, so a link keeps it.
- The totals count all packages of the chosen edition, whatever results are listed.

Acceptance criteria:

- [x] Packages that compile or not, pass their own tests or not, match Node or not can be listed, also combined.
- [x] Quality: one rule for all buttons, one predicate for a result's count and its list.

## Verification

`tests/issue-11074-npm-result-filters.test.ts`, `tests/issue-11020-npm-page-order.test.ts`. Looked at in Chromium at 1300
and 390 px with the published figures.
