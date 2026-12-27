---
id: 10002
title: "Keep saved page methods callable when the program overrides them"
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
related: [9847, 9951]
---

# Keep saved page methods callable when the program overrides them

Lit saves a bound DOM method, replaces it with a wrapper, and calls the
saved method from that wrapper. The page library looked up the wrapper
again on the host. The resulting recursion failed a test for removing
an attribute in the lit-html if-defined directive.

Preserve dynamic reads on names that are methods only on some receivers.
For writes, distinguish method shadows owned by the program from values
handled by a host setter. Include non-callable replacements, dynamic keys,
page prototypes and a real event handler in the regression suite.

The regression is in `tests/issue-10002-page-method-write.test.ts`.

## Verification

The Lit 3.3.3 if-defined suite on the pinned sources failed 1 of 14 cases in CI run 52056040554. The generated library reproduced repeated entry to the wrapper. With this fix on #9742 the original suite passed 14/14 natively and 14/14 in standalone Wasm (2,325,622 bytes, 18.993 seconds compiling, no diagnostics). Only this one of 58 files was rerun. No aggregate pass rate inferred.

The type check and 11/11 tests in four DOM suites passed on that base, including saved calls after a function and a null assignment, dynamic keys and prototypes, onclick delivery, missing methods on another receiver, and prototype deletion on both backends. The new static test threw a TypeError on the unchanged page implementation. Its initial prototype assertion compared the i32 representation with a Boolean. It now returns the predicate as text. The three edited production files were unchanged on main 650081626f563, which includes #9742.

## Review follow-up

Review found that ordinary assignment can fail on a read-only method or a non-extensible receiver. Read the descriptors without evaluating the member or Symbol.toStringTag. Exercise both constant and computed keys, including inherited non-writable methods. The type check and 113 tests in 7 suites passed on 650081626f563 with the fix. Rechecked the pinned if-defined file with the final code. All 14 original cases passed in native JS and standalone Wasm (2,199,688 bytes, 17.116 seconds compiling, no diagnostics).

## Borrowed methods

A non-extensible element rejected writes correctly, but the old empty-key store probe then confused it with Storage and bound a borrowed method to the wrong receiver. A focused Wasm test returned null instead of "yes" and the pre-push check stopped that revision. The explicit store probe leaves the operation codes intact and distinguishes a genuine empty-key write. With the final change on 650081626f563, the type check and 119 tests in 9 suites pass, including the borrowed method, inherited and own non-writable methods, non-extensible receivers, getter counts and both request formats. The pinned if-defined file passed all 14 cases in native JS and standalone Wasm (2,199,723 bytes, 22.226 seconds compiling, no diagnostics).
