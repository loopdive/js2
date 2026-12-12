---
id: 7795
title: "Scan proved whitespace and comments in Prepared standalone"
status: done
created: 2026-12-05
updated: 2026-12-12
completed: 2026-12-08
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
goal: ir-full-coverage
related: [7754, 7755]
sprint: current
---

# Scan proved whitespace and comments in Prepared standalone

The existing ASCII switch optimization can skip uncomplicated whitespace. Acorn still leaves the checked loop for line endings and both types of comments. The scanner can share an authenticated cursor and UTF-16 view across those iterations when the source's live methods and settings permit it.

## Implementation plan

- Extend the existing switch-loop proof with the exact source branches for line endings and comments. Derive fields and method identities from the source AST and check the closed module predicate.
- Share the cursor, descriptor checks, method identity tagging, ASCII masks and slow continuation with the existing standalone scanner. Keep effect checks in the native runtime and move the switch plan's IR emission out of the main AST lowerer.
- Publish the cursor once at the first unhandled iteration or proved exit. Preserve callback, location, mutation, EOF and error behavior through the source continuation. Require the existing size and layering gates with no allowance.

## Verification

- On the public parent for the Acorn integration the warm, input-resident Acorn 8.16.0 self-parse went from 60.24 to 57.55 ms and from 60.21 to 57.32 ms in the reverse order. The paired median reductions were 4.60% and 4.28% (60 blocks per order). Native Acorn on V8 took 3.26 ms in both orders.
- The raw public-parent and candidate builds match the locally tested modules byte for byte. Raw and O4 matched 23 exact AST cases. The optimized candidate matched Deno and all 41,889 Acorn token labels and spans plus EOF. The compiler recorded zero abort bodies and both modules have zero imports.
- The separate diagnostic counted 6,256 line endings, 784 line comments and 197 block comments in Acorn's self-parse.
- Six focused tests pass, including the two existing scanner suites. The 42 sampled compatibility pairs were byte-identical across the three existing routes. TypeScript, inventory, import cycles, and the scoped function and file-size gates pass.

The review branch is based on the [existing switch-loop PR](https://github.com/loopdive/js2/pull/7790) with current main merged. Its baseline and candidate both stop at the existing Acorn TokenType binding admission refusal. The runtime figures above were measured with both variants on the published [full Acorn integration parent](https://github.com/loopdive/js2/pull/7840). The review branch passes the six focused rules and tests.

Coordination and the full measured result are in [the standing coordination PR](https://github.com/loopdive/js2/pull/7526#issuecomment-7438359691). Independent release review and upstream integration remain open.

Regression test: `tests/prepared-proven-trivia.test.ts`.

## Public main integration, 2026-12-12

The port to `838d7d6b9e15` uses that revision's shared cursor for word, token, terminator and switch scans. On pinned Acorn 8.16.0 the planner identifies one trivia loop, `skipSpace`, and its two comment methods. The planner still admits the word scan in `readWord1`, the terminator in `readString` and the token region in `nextToken`.

Each input ran in six independent groups with 240 timed warm parses per arm. The two controls used the identical main binary. The table gives median elapsed times and paired reductions with 95% bootstrap intervals.

| Input | Main | Identical control | Port | Port vs main | Port vs control |
| --- | ---: | ---: | ---: | ---: | ---: |
| Acorn self | 64.241 ms | 65.989 ms | 59.698 ms | 6.23% [4.59%, 7.75%] | 6.24% [4.71%, 8.20%] |
| real/edge.js | 3.386 ms | 3.403 ms | 2.947 ms | 13.88% [10.86%, 16.27%] | 14.96% [11.03%, 17.98%] |

The paired reduction was positive in every group against both controls on both inputs. The edge entry retained each AST through the same handle interface on all arms. O4 module size increased from 2,879,496 to 2,880,596 bytes (+1,100).

The source-built raw and O4 modules each matched all 23 reference ASTs with zero imports. Required Prepared compilation reported zero abort bodies. A separate token driver matched 41,889 native Acorn tokens and EOF, including every label and UTF-16 span, before and after O4. The fourteen scanner tests passed across five suites. Two 60-second timeouts during concurrent full builds passed when rerun in isolation. TypeScript, inventory, import cycles, LOC and function budgets passed. Nine comparison modules from three source shapes on the JS-host and direct compiler routes were byte-identical to their respective controls.

Raw corpus SHA-256 `4a36ececcccc3932671ef5ac54f34385ebc158afe154edcc660fd9d28d12fdf6`. O4 corpus SHA-256 `01f5e4127e68c971fbfeee4c5dca74422fdc8d92a74390c1de9dd1b04605f8a1`.
