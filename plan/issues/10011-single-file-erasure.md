---
id: 10011
title: "Restore JavaScript lookup in erased single-file projects"
status: done
created: 2026-12-27
sprint: current
priority: high
reasoning_effort: medium
horizon: s
feasibility: medium
task_type: bugfix
area: ir
goal: npm-library-support
related: [9949, 9854]
---

# Restore JavaScript lookup in erased single-file projects

[CI on 29c49c2e41](https://github.com/loopdive/js2/actions/runs/52064719742)
reports 771/2865 React DOM and 227/238 React tests. The generated inputs
use a single .ts file and an empty resolution table. #9949 kept the .ts
extension even after erasure, so generated closures missed the JavaScript
lookup rules. On 05c131c29b9b a 593-byte factory compiled with an out-of-scope
diagnostic and trapped on invocation. A nested predicate also lost its call
plan. With the new name each function returned 1.

## Implementation Plan

In src/ir-option/javascript-program.ts let projectedNames use the JavaScript
name for a single source when the resolution table is empty. Preserve
explicit lookup edges, multiple keys with a table and the collision guard
from #9949. Keep the table itself. In javaScriptProgram retain the original
source name on a suffix change even when no text offset changed.

Extend tests/issue-9949-erased-module-identity.test.ts with standalone and
linear checks for calls in a nested factory and an unedited body. Check
the source name and content, retained aliases and both file orders.
Measure the separate React DOM program 4 against its 2024 scored tests.

## Additional measured constraint

The first diagnostic run at 10240 MiB compiles program 4, yet 378 cases
still fail. The project resolver returns one file but withNodeModules adds
three compiler-owned JavaScript files and a table of Node targets before
erasure. Preserve the same semantics for one user input with these files.
Move the importer's key along with the entry, without changing specifiers
or generated targets. Explicit user edges still disable renaming. Test an
actual Node import and a nested capture together. Reuse the same input
key list in projectedNames and the name map, as requested in review.

## Verification

26 focused checks passed. The React DOM program 4 worker loaded the same
28 files in the same order. At 10240 MiB the original graph produced 378
failures. The final change passed 2024 of 2024 scored tests at 10240 MiB
and again at the existing 6144 MiB limit. With 6144 MiB the worker validated
23367725 bytes and took 179.424 s to compile. Total wall time was 203.08 s
and peak RSS was 7046496256 bytes. Native and Wasm status vectors agreed
on all 2045 cases including 15 gated and six native failures. No score,
input or worker budget changes. This only rechecks program 4 of seven.
