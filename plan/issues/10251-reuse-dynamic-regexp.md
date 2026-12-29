---
id: 10251
title: Reuse the last compiled dynamic RegExp matcher within one program
status: done
completed: 2026-12-28
created: 2026-12-28
sprint: current
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: regexp
goal: npm-library-support
related: [10244, 9231, 7699]
---

## Measurement

The dynamic ansi-regex workload in 57008ea7ca82ed matches all three Node
answers, but runs at 0.090 times Node speed. In 1,200,000 profiled operations
the largest self sample counts include the constructor, parseAlt, emitNode
and escapeUnit. A string supplied to the constructor repeats across calls.
The existing fast path for copying a branded RegExp does not cover this case.

## Implementation Plan

- Reserve one nullable matcher with the dynamic pattern compiler in
  src/backend/wasmgc/resources/native-regexp-pattern-compiler.ts. Reset it
  with the program. Compare the original source by string identity and
  the complete parsed flags before entering the parser. Only publish a
  successful compile, after escaping the public source.
- Keep coercion, flag validation, errors, wrappers, descriptors and lastIndex
  on the existing path. RegExp.prototype.compile replaces the matcher slot.
- Keep the driver in src/runtime/wasmgc/values/regexp-pattern-compiler/driver.ts
  independent of reservations. The quality criterion is one matcher layout
  shared by literal and dynamic construction, with one helper for reuse.
- Test identity, flag and source changes, failures and mutation against Node.
  Check a positive reuse path and that a literal-only module has no new state.
  Compare full standalone operations against Node and the unchanged compiler.

## Results

A diagnostic copy of the Wasm counts five constructor driver calls and
three scans. The second use and the use after a failed compilation share
the first matcher. A flag change parses again. Coercion still runs on
every construction. A control without dynamic construction has no slot.

Node 25.9.0, standalone O4, dynamic input, 18 groups after six warmups,
rotating order and direction. Node runs the same generated driver. Each
group checks the same 60,000 operations on all three engines for ansi-regex
and 300,000 for strip-ansi. Times are medians in microseconds per call.
The ratio is the median of the paired Node time divided by the Wasm time.

| Package | Node | Before | After | Speed relative to Node | Bytes before → after |
| --- | ---: | ---: | ---: | ---: | ---: |
| ansi-regex | 0.272 | 3.195 | 0.151 | 1.81× | 121,976 → 122,018 |
| strip-ansi | 0.034 | 0.175 | 0.175 | 0.20× | 77,852 → 77,852 |

The paired improvement for ansi-regex was 21.37×. The unchanged and
modified modules from 5caf1880bf4cb6 have the same respective hashes
after rebuilding on 54cb14dc71e623. The strip-ansi control constructs
once and produced byte-identical modules.

The most recent matcher retains its source, including a substring's
backing store, until replacement or program reset. Equal text in a
different string object can miss. This trades hit rate for a constant-time
check and a single retained entry.

The RegExp subclass case in tests/issue-9992-regexp-flags-word.test.ts
traps in Mine_get_dotAll on unmodified 54cb14dc71e623 too. It is separate
from dynamic compilation. No full test262 result is claimed here.
