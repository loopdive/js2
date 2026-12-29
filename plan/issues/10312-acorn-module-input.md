---
id: 10312
title: "Keep the native messaging module in Acorn's differential corpus"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
reasoning_effort: high
feasibility: high
task_type: testing
area: compiler
goal: performance
related: [7682, 10300]
---

## Problem

After the removal of the old compiler in PR 8896, the Acorn corpus
still reads a deleted example. On the main branch after PR 10089,
loading even the small corpus fails with ENOENT before any comparison.

## Implementation Plan

Keep the original module as inert test data in tests/dogfood/fixtures.
Share the real input loader in acorn-corpus.mjs and preserve both
logical names, order and parse modes. No runtime adapter or optional
file lookup is needed. Verify byte identity against the previous
input and cover the required pair in the normal test suite.
Run the Prepared Standalone corpus against the pinned parser.

## Results

The module fixture matches the last example before PR 8896 byte for
byte. Both corpus readers now get the same sorted feature inputs and
parse modes from one loader. The focused test checks the real input
order and modes and identifies the async export in the module AST.

The standalone run on 2026-12-28 compiled Acorn 8.16.0 without abort
bodies. All 23 ASTs, 41,890 tokens including EOF, both API cases and
three replacement inputs matched. To repeat the run, use
`node --max-old-space-size=8192 --import tsx tests/dogfood/acorn-prepared-standalone-corpus.mjs`.
