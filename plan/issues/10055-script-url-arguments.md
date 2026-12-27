---
id: 10055
title: "Compile a script URL passed through a string slice to Function"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
goal: npm-library-support
related: [8907, 9132, 10041]
---

## Problem

The React DOM form callback in the [December 27 npm run](https://github.com/loopdive/js2/actions/runs/52083277201)
passes the result of `action.slice(11)` to Function. The action came back
through the DOM. Its script text was in the module as a URL literal, but
there is no proof that an arbitrary call to slice will return that text.
The Prepared program stops on the unknown body. A generated typed entry
places the actual source in a separate module.

## Implementation Plan

- Collect distinct candidate bodies for constant script URLs in the
  same source file, bounded by the existing function-text limits. Only
  consider one-argument slices and substrings at the scheme length.
- In the existing Function text discovery, keep literals stable for
  retries. Never assume a particular method implementation. Evaluate the
  call normally, compare the actual string and the identity of Function,
  and keep the ordinary path when the assumptions fail.
- Check both standalone representations with a genuine form, observable
  side effects, a replaced constructor, and fresh function identities.
  Check shadowed bindings, module scope, literal numbering and the cap.
  Verify the extracted failing operation separately from the full suite.

## Verification

Four focused checks passed with the two standalone representations and
module discovery. The 179 direct files under test/built-ins/Function all
passed on the verified standalone IR path with the honest oracle.

An isolated reproduction of the React DOM form action produced a
472,905-byte module and the expected error. This covers the action in
isolation. Two separate stack trace cases remain open. The complete
React DOM suite has not been rerun with this change.
