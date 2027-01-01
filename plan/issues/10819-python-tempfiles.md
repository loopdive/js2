---
id: 10819
title: "Python AOT: open temporary files using CPython streams"
status: done
completed: 2027-01-01
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: compiler
language_feature: python
goal: npm-library-support
related: [10623, 10550]
---

## Problem

The unmodified test_base64 stops in open() before its command-line
cases can report the reference platform's subprocess skips. The guest
driver changes to /tmp. Direct compilation only has read-only sources.

## Implementation Plan

Use one evaluator-local namespace and descriptor table in posix.ts.
Share file contents across independent opens, offsets across duplicates
and retain unlinked files through their last descriptor. Protect the
supplied source tree and keep all file access independent of the host.
Build CPython's pinned _pyio file and buffering classes in python-streams.mjs
instead of another stream implementation. Set the same working directory
in direct.py as in the embedded driver.

Compare both standalone targets with the guest, including test_base64
case IDs and skips. A partial suite must remain incomplete. Test isolation,
positioning and mode errors in tests/issue-10819-python-tempfiles.test.ts.

## Verification

The original 3.14.6 test_bufio passes all four cases on both direct
backends. The previous 27 complete suites retain all 396 passing IDs.
The unmodified test_base64 reports the guest's 35 successes and six
skipped IDs on each backend. Its lazy import case skips on the direct
implementation guard and on missing subprocess support in the guest.
The suite remains incomplete. No runner thresholds changed.

The file tests compare descriptor lifetime, sparse writes, UTF-8 and
newlines, owner permissions and mode errors against the WASI guest.
Additional checks cover source protection and per-compilation isolation.
