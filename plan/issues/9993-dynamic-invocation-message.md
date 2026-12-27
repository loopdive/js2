---
id: 9993
title: "Use the ordinary call TypeError wording for dynamic source calls"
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
related: [9760, 3518]
---

# Use the ordinary call TypeError wording for dynamic source calls

An invalid call throws a TypeError. The text is implementation-defined.
The source IR and the common invocation dispatcher currently describe the
same situation differently. The original [React class test](https://github.com/facebook/react/blob/eaf3e95ca92be7a23d3c9cc8ffd6f199a40be401/packages/react/src/__tests__/ReactES6Class-test.js#L67-L94)
checks the wording of an error delivered through the page.

Use one message selector when planning, checking and emitting the invocation
resources. A pack that handles dynamic callees uses the ordinary call wording.
All entries in the pack share a failure path. Internal accessor-only packs
keep their existing literal inventory. Keep the error class, receiver and
order of effects intact. Never look up a property a second time to name it.

Verify missing methods, computed calls, a non-function, a working call and
argument evaluation after a getter on both standalone targets. Exercise
the actual pinned React package and its unmodified tests separately.

## Verification on be71ba27777f with this change

Across six targeted suites 225/225 tests passed, including method reads, computed keys, non-callables and getter/argument order on standalone WasmGC and linear memory. Type checking passed.

The unmodified React 19.2.6 suite at eaf3e95ca92be7a23d3c9cc8ffd6f199a40be401 registered 259 tests across 18 files. 238 passed on the native reference and all 238 passed on standalone Wasm, including the missing render function in ReactES6Class-test.js. The 21 native failures remain outside the score. Both programs validated (31,810,339 bytes total). The [earlier CI measurement](https://github.com/loopdive/js2/actions/runs/52056040554/job/160958085367) was 237/238 on a different revision.
