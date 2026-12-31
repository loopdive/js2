---
id: 10206
title: "A missing key of a built-in held in part is proven by its hash"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: s
feasibility: medium
task_type: performance
area: runtime
goal: npm-library-support
sprint: current
related: [7725, 9153, 9158, 10136, 10189]
assignee: "ttraenkler/npm-speed"
---

# Misses of built-ins held in part

## Problem

The realm holds a built-in prototype or constructor without the keys that the program does not name. The quick read
(`hinted-data-get.ts`) takes no miss of such an object, and the lookup compares the key with every left-out name by
SameValue. `date.missing` takes 188 ns, `Date.missing` 112 ns (2026-12-27, Node 25.9). Libraries ask such questions to
tell values apart (`val.constructor.isBuffer`, `val.toDateString`): 26 to 58 % of three of kind-of's sample calls.

## Implementation Plan

- `held-in-part-miss.ts`, one function `(object, key) -> i32`: the hash of the key is none of the left-out names'
  hashes. `js.object.unheld` (9153) has that search by halves, which moves there with the hashing of names.
- `hinted-data-get.ts` asks it where it refused such an object, so the read goes on up the chain.
- `abortUnknownOwnMiss` asks it first. What it does not prove is compared name by name as before, so a left-out name
  still ends at its named abort, and so does a name with the same hash as one.
- The quick read of a function ended at `Function.prototype`. It now goes on to `Object.prototype`, whose miss is the
  answer, where the program has not changed the parent of `Function.prototype`.
- **Quality criterion:** one search over hashes for both users; no list of names is written twice.

## Result (2026-12-27, Node 25.9, 10189 against the change)

| ns per read of a missing key | before | after |
| --- | --- | --- |
| a Date | 188 | 20 |
| a RegExp | 49 | 20 |
| `Date`, `Map`, `Object` | 112 to 188 | 36 |
| a function, a class | 45 | 25 |

kind-of's calls on a RegExp, a Map and a Date are 1.55, 1.15 and 2.4 times as fast. The mean of 59 sample calls of 25
packages is 1.018x, the others stay within the noise. A package grows by 1.5 to 2 kB (`acorn` 0.15 %, `clsx` 1.9 %).
A second copy of the loop up the chain for functions cost 0.3 kB more and saved nothing.

Checked: `tests/issue-10206-held-in-part-misses.test.ts` against Node (it fails when the function answers 1 for every key),
77 related test files without a failure that the base does not have, and a fresh-context review that ran 25,633 reads
with and without the change, among them names whose hash equals that of a left-out one: no difference. The related tests
found that the read of Function.prototype alone must keep its plain test, which a later pass recognises. test262 was not
run locally.
