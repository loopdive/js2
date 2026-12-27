---
id: 9952
title: "runtime: preserve supplied arguments and holes at the JavaScript value bridge"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: runtime
goal: npm-library-support
related: [8932, 8980]
---

## Problem

The review of the public interface (§3–4) found that a value of `undefined` erases information
when a program crosses the JavaScript boundary. At `5d49e835` both standalone and linear
IR returned 1 for the wrapped `count(1, undefined)` but 2 for the same call inside the
module. With an explicit rest parameter, `both(first, ...remaining)` observed one argument
when the caller supplied none. The wrapped identity function changed `[1, , 3, ,]` into
a dense array. This also ran callbacks for absent indices.

## Implementation Plan

1. Pass the original arity in the value ABI. Keep the narrow typed scalar default convention
   separate. Ensure JavaScript wrappers with explicit rest parameters can omit fixed parameters.
2. Transfer the length and own indexed values of ordinary IR arrays. Register identity before
   copying children. Avoid additional Wasm calls for dense elements. Keep old modules readable.
3. Exercise the public compile and wrap APIs on both IR targets. Assert presence independently
   from values, compare with internal calls and verify default side effects, aliases and cycles.

## Acceptance

- Missing, leading, internal, trailing and extra arguments have the same count and index
  presence at the boundary as in JavaScript. Typed optional and default parameters still work.
- The returned and incoming sparse arrays preserve keys and length. Only present own indices
  are read, once per value. Inherited indices and named properties stay outside this indexed
  transport. Accessors become data on the receiving side.
- Existing bridge suites continue to pass. Document any module size change independently.


## Local verification

Against 5d49e835797fd the ten focused cases went from 2 passing to 10
on the two IR targets combined. The narrow array probe grew by about
48.6 KB on WasmGC and 81.8 KB on Linear Memory. The gap marker relies on
the nonnegative handle contract. Previously compiled modules retain their
original transport behavior. Optional typed scalar conversion is unchanged.
The broader test run passed 38 of 39. The same Date string comparison also
fails on the unmodified compiler in Europe/Berlin because the guest uses
UTC and the expected value uses the host timezone.

A TypeScript entry re-exporting a JavaScript rest function was a separate
control. Both backends observed one argument for an empty call before
the wrapper change and zero afterwards. All 12 focused tests now pass.
The earlier combined run passed all 49 tests under UTC.

The permanent reproductions are in tests/value-bridge-presence.test.ts.
