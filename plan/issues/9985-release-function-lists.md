---
id: 9985
title: "Let preparation release original IR lists during optimization"
status: done
created: 2026-12-27
sprint: current
priority: high
reasoning_effort: high
horizon: s
feasibility: medium
task_type: performance
area: ir
goal: npm-library-support
related: [9931, 9983, 9967]
---

# Let preparation release original IR lists during optimization

The full npm entry must fit in the catalog worker. Even when optimization
replaces a function and its analysis no longer retains the old body, the
lowering and async preparation frames hold the original inputs until the
whole compilation unwinds.

- Finish lowering and async setup in separate calls. Preserve failures,
  validations, allocation accounting, observations and the order of steps.
- Only a fresh packet in whole-program preparation may adopt the optimizer
  list. Never modify frozen input, a joined source, or a direct caller's
  typed packet. Permission to freeze alone grants no permission to replace.
- Test frozen source joins and repeated typed entry, both with real
  optimization. Check the effect separately and combined with range analysis
  and earlier function release. Keep final program contents unchanged.

## Verification on 2026-12-27

On be71ba27777f the new join test failed before this change. Type checking
and 61 tests passed with the change across #3518, #6837, #9174 and both new
controls. In a separate integration with #9713 the callback moves to the
creation of its working copy. Eleven focused checks passed there too.

Node 25.9.0, 15-function TypeScript fixture. Count discarded IR bodies
with weakly keyed markers at finalization while the final functions and
the ranges remain live. Four runs per tree, one per combination.

| Tree | Original | Range change #9983 | List change #9985 | Both |
| --- | ---: | ---: | ---: | ---: |
| be71ba27777f | 35 | 35 | 30 | 30 |
| Integration including #9713 | 20 | 15 | 15 | 0 |

All eight final IR digests were
`d1e038477d727fc9a63f9c2255540946eb17980a173aa5413d166278452f2842`.
A live final function can share individual instructions. These are counts
of obsolete function objects, with no inference about package peak memory
or total compilation time.
