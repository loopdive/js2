---
id: 7789
title: "Index anchored word alternatives in Prepared runtime RegExp programs"
status: done
completed: 2026-12-25
created: 2026-12-04
updated: 2026-12-25
priority: high
feasibility: medium
horizon: s
sprint: current
goal: performance
parent: 7682
depends_on: [7699]
related: [7369, 7698, 3780, 4065]
assignee: "ttraenkler/codex"
---

# Indexed keyword matching in the Prepared RegExp engine

Acorn 8.16.0 builds keyword sets at runtime with `new RegExp("^(?:" + words + ")$")`.
On the pinned ES2025 self-parse, `readWord` called its keyword test 16,184 times.
The old direct compiler used its indexed literal representation for every call.
Prepared interpreted all 16,184 keyword patterns in the backtracking VM. Three
32-parse CPU profiles per build attributed 7.05 ms per parse to `readWord`
and its runtime callees on Prepared, and 2.34 ms on direct. These figures
charge nested Acorn functions to their own source locations.

Share the direct compiler's index writer and matcher with the Prepared runtime.
After the ordinary parser has validated the full pattern, select a no-flags
`^(?:...)$` envelope whose body consists entirely of ASCII letters, digits,
underscores and separators, with at least one separator. For each alternative
store its UTF-16 span, length and FNV-1a hash. Verify actual UTF-16 units on
a hash hit. The ordinary constructor, group-zero capture result, flag handling
and normal bytecode compiler supply the surrounding RegExp behavior.

## Measurement

A source build on the integrated compiler at `c4fa57005b0e` reproduced all 23
V8 reference ASTs before and after Binaryen O4. Both artifacts have zero imports.
Three instrumented self-parses recorded 16,184 indexed searches and zero VM
starts at the keyword test after the change. O4 size grew from 4,587,121 to
4,587,882 bytes. The two module hashes start with `615fad45de73` and `8df069b7e06c`.

Node 25.9.0 ran four isolated processes per direction. Each lane warmed up 24
times before 60 rotating blocks of two parses. Results are milliseconds per
unprofiled self-parse. The intervals bootstrap the median paired block ratios.

| Lane | Forward median | Reverse median |
| --- | ---: | ---: |
| Prepared baseline | 111.61 | 132.17 |
| Prepared with the index | 105.52 | 120.46 |
| Old direct Wasm | 76.67 | 83.05 |
| Native V8 | 4.02 | 4.15 |

Paired wall time fell 6.73% (95% interval 4.10–8.55%) and 7.38% (4.32–9.51%).
Parser-thread CPU fell 7.26% and 5.54%. Process CPU fell 6.90% and 4.65%.
The first invocation took 455/595 ms on the candidate and 1,024/523 ms on the
baseline. Module compilation took 12/16 ms on the candidate, instance
initialization 24/26 ms, and process/harness startup 26/36 ms.

The source regression compares against Node across identical-length hash
collisions, empty and duplicate alternatives, full-match captures, newlines,
flags, escaped separators, character classes, captures, non-ASCII and invalid
syntax. Fourteen byte-comparison fixtures each preserved the default JS host,
forced-direct JS host and direct standalone outputs on the integrated stack.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with `080293e2b3` (2026-12-04); covered by `tests/issue-7699-prepared-regexp-constructor.test.ts`.
