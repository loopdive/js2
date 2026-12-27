---
id: 10020
title: "AsyncLocalStorage loses its stores: a read of a realm record moves behind the write"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: critical
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
goal: async-model
related: [9540, 9857]
---

# #10020 — A read of a realm record moves behind the write

## Problem

Since #9857 (on main 2026-12-27 04:07Z) every program loses what `AsyncLocalStorage` holds:

```js
import { AsyncLocalStorage } from "node:async_hooks";
const storage = new AsyncLocalStorage();
storage.run("ann", () => console.log(storage.getStore())); // Node: ann, js2: undefined
```

All three tests of `tests/issue-9540-async-context.test.ts` fail on main 106191a692d. No check noticed: the queue runs the
root tests that a pull request changes, and #9857 did not change this one.

The cause is one row of `runtime-operations.ts`: "the vector of the arguments never changes", so `js.closure.argument`
was a constant and could move anywhere. The same operation also reads the realm's own records, whose elements
`js.object.promise-record-set` replaces: the async context, a generator's queue of requests, unhandled rejections, the
waiters of `Atomics`. `exchangeAsyncContext` reads the context, writes the new one and answers the old: the read moved to
its only use, behind the write, so the exchange answered the new context.

## Implementation Plan

- `src/ir/analysis/runtime-operations.ts`: the row becomes `READS_OBJECT`. The write has no row, so it conflicts with
  every read. The operation can still be dropped, moved past what writes no object state, and shared.
- Not done: a second operation for records. It would keep the arguments of a call constant, but each of the about 50
  places that read a vector would have to choose the right one, and a wrong choice is this error again.
- Quality: no new code path, one row of the table and the reason beside it.

Acceptance: the tests of #9540 pass; the proving programs keep their bytes.

## Result (2026-12-27, against main 106191a692d)

- `tests/issue-9540-async-context.test.ts`: 3 of 3 pass, none before.
- `scripts/prepared-byte-identity.mts`: all 805 programs have the same bytes, so nothing became slower there.
- `tests/issue-9857-call-effects.test.ts` has a case for the two operations, so a change of the table meets it.
