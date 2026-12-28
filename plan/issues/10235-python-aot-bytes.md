---
id: 10235
title: "Python AOT: byte literals and CPython bytes objects"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: frontend
language_feature: python
goal: npm-library-support
related: [9882, 10045, 10103]
---

## Problem

At 19fa5468831b8e, CPython's object library constructs bytes from a list of
integers, but a bytes literal is refused before translation. Of 633 files
in CPython 3.13.18 Lib, 461 parse and 101 stop first at this refusal.

## Implementation Plan

- Decode Python byte escapes separately from Unicode escapes and keep a
  distinct expression for bytes, including raw and adjacent literals.
- In the AOT object path, construct the immutable constant once with the
  linked CPython library. Preserve embedded zeros and high bytes.
- Evaluate known byte sequences in the staged path. Refuse uses for
  which no correct representation is available.
- Compare real compiled programs to CPython, check invalid literals and
  repeat the per-file parser census on the same sources.

## Result

WasmGC with the CPython object library now makes each byte constant once.
The staged compiler also handles known bytes. Runtime bytes still require
the object library. No interpreter or extra C build is needed.

- `tests/issue-10235-python-aot-bytes.test.ts` compares the output with
  CPython 3.14.7 and checks every byte, invalid syntax and Python exceptions.
- `node --import tsx tests/dogfood/python-quopri.mjs /path/to/Python-3.13.18/Lib`
  compiles the original constants and four helpers from Lib/quopri.py with
  literal inputs. Their results match CPython for all 256 values. The rest
  of the module is outside this check. Direct AOT translation of the same
  helpers still stops at `assert`.
- `node --import tsx tests/dogfood/python-stdlib-parse.mjs /path/to/Python-3.13.18/Lib`
  now accepts 544 of 633 files, including all 461 previously accepted.
  The most frequent remaining first errors are private names (52) and
  async syntax (18). This measures parsing alone.
