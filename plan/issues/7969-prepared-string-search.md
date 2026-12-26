---
id: 7969
title: "Run String.prototype.search with the standalone IR RegExp protocol"
status: done
completed: 2026-12-25
created: 2026-12-12
updated: 2026-12-25
priority: high
reasoning_effort: high
goal: standalone
related: [7920, 7826, 7693]
---

# String.prototype.search on the standalone IR path

On main `ea0e73f22f5f`, the official ES5 edition includes 29 String.prototype.search files.
Five pass, six fail to compile and eighteen reach an unsupported built-in call.

The default search protocol shares pattern construction, receiver coercion and RegExpExec with
String.prototype.match. Search saves the old lastIndex, sets it to positive zero when required,
executes once, then restores the saved value after normal completion. Comparing with SameValue
preserves the distinction between signed zeroes and avoids observable redundant writes. A miss
returns −1. A hit returns the match object's index, including any value supplied by an accessor.

On the working branch all 29 ES5 originals pass with verified IR execution. Focused Node comparisons
cover cursor restoration before an observable getter, an exec exception, sticky matching and
coercion order. Programs that may replace Symbol.search still require separate symbol dispatch.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with PR 8032 (`79378d8956`, 2026-12-12); covered by `tests/prepared-string-search-protocol.test.ts`.
