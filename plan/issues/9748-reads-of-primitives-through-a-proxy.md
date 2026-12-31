---
id: 9748
title: "Prepared path: a primitive reads through a proxy above its prototype, and a linked object takes another prototype"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: medium
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
es_edition: ES2015
goal: ir-full-coverage
sprint: current
related: [9401, 9723]
---

# #9748 — Reads of a primitive through a proxy

## Problem

`staging/sm/strict/primitive-this-getter.js` stops on the standalone IR path (branch of #9723, 2026-12-26). It gives
`Number.prototype` and its siblings a proxy as prototype, reads through it, then gives them a second proxy. #9723 answers
only writes there, and #9401 no second prototype change of an object that a proxy is above.

## Implementation Plan

- **Reads.** `throughProxyAbove` (`dynamic-member-reads.ts`) replaces `byProxyAbove`: one test for the read and the write
  of a primitive, which asks the proxy with the primitive as receiver where the prototype has no own such key. The reads
  by a constant key, a string, a number and a Symbol call it by `primitiveGet`.
- **Prototype change.** An object that `link-proxy` linked is a record that holds its link itself, so its
  [[SetPrototypeOf]] is the ordinary one. `byLinkHolder` (`proxy-dispatch.ts`) sends each record there, before the proxy
  test: that test stops at a primitive's prototype, which has an internal slot. The cycle search of #9723 holds for it.

### Acceptance criteria

- The staging file passes, the 805 proving programs keep their bytes, and each case agrees with Node or stops.
- Quality: reads and writes share one test for the proxy, and the ordinary prototype change is written once at a site.

## Result

The staging file passes. `tests/issue-9748-reads-of-primitives-through-a-proxy.test.ts` compares seven programs with Node.
The 805 programs keep their bytes.

Cost, in a program that holds a proxy, changes a prototype and reaches a wrapper prototype (2 million turns, unoptimized,
before and after, the better of two runs): a read by a constant key 165 and 181 ms, by a computed key 333 and 364 ms, ten
reads per turn 2,333 and 2,602 ms; size up to 1 % more. Other programs are unchanged.

What still stops, never with a wrong answer:

- any other use of a wrapper prototype or a wrapper object with a proxy above it, also as the target of `Reflect`;
- a prototype change through a proxy whose target is such an object, and of an object made by `Object.create(proxy)`.

Found in review, older than this change and wrong without a proxy too: `split`, `replace`, `replaceAll`, `match` and
`search` ignore a `Symbol.split` or a sibling that a program puts on a prototype of a string separator
(`String.prototype[Symbol.split] = f`). It needs an issue of its own.
