---
id: 10189
title: "The quick read of a property goes up the whole chain"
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
related: [7725, 7756, 10136]
assignee: "ttraenkler/npm-speed"
---

# Reads up the chain

## Problem

The quick read (`hinted-data-get.ts`) finds data of the object and of its parent, and since 10136 it proves a miss where
the parent is `Object.prototype`. A property two levels up, or missing in an instance of any class, takes the general
lookup, which starts again at the object. That is 2 to 3 times as slow: `o.m` with `m` two classes up takes 34 ns
(2026-12-27, Node 25.9), one level up 10 to 15 ns.

## Implementation Plan

- `buildHintedDataGet`: what is asked of one object becomes one builder (its table, then the proof that it has no such
  key). It serves the object and a loop that goes up until a property is found, the realm's `Object.prototype` proves
  the miss, or something is uncertain, which the lookup answers as before.
- The first step stays outside of the loop. With one loop for all levels, `acorn` was up to 12 % slower: most reads end
  at the object or its parent, and a branch that serves both is foreseen badly.
- The elements of arrays, texts as objects and typed arrays, and objects known only in part, are now refused on every
  level instead of on the first.
- **Quality criterion:** the questions about one object are written once, and the builder is split by concern: these
  questions, the way up the chain, and the bags of functions.

## Result (2026-12-27, Node 25.9, main against the change)

| ns per read | main | change |
| --- | --- | --- |
| method two classes up | 34 | 15 |
| method one class up from an instance of the third | 33 | 17 |
| missing in an instance of a class of three | 48 | 27 |
| missing in an instance of a class of one | 34 | 20 |
| missing in a Map | 33 | 14 |
| own property | 14 | 14 |

59 sample calls of 25 npm packages stay within the noise (1.000 on average), and so does their size (11,004,167 and
11,009,316 bytes): few of the calls read that far up. Date, Map and RegExp values in kind-of do not gain, as their
prototypes are held only in part there.

Checked: `tests/issue-10189-reads-up-the-chain.test.ts` against Node (without the refusal of elements and texts on the way
up it fails), 59 related test files with the same 9 failures as main, and a fresh-context review that compared about 8,500
reads of objects of all kinds with Node: no difference that main does not have. test262 was not run locally.
