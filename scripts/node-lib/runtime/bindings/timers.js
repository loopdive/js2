// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Node keeps every timer of a program in lists of its own and asks libuv for one wake-up at a time. Here that wake-up is
// a `setTimeout` of js2 (`src/stdlib/timers`), which also waits only while something counts.
const { setTimeout, clearTimeout } = globalThis;
/** Without a host that tells the time, `Date.now()` stands still: what was waited for has passed all the same. */
let waitedUntil = 0;
const now = () => Math.max(waitedUntil, requireBuiltin("internal/perf/utils").now());

const immediateInfo = new Uint32Array(3);
let callbacks;
/** Calls Node's function `name` as an entry into the program: what it leaves in the queues runs after `settle`. */
function enter(name, settle) {
  const { runNextTicks } = requireBuiltin("internal/process/task_queues").setupTaskQueue();
  callbacks ??= requireBuiltin("internal/timers").getTimerCallbacks(runNextTicks);
  settle(callbacks[name](now()));
  runNextTicks();
}

let timer;
/** When the timer is due, also while nothing waits for it. */
let expiry = Infinity;
let isAwaited = false;
function wait() {
  clearTimeout(timer);
  if (isAwaited && expiry !== Infinity) timer = setTimeout(expire, Math.max(expiry - now(), 1));
}
function expire() {
  waitedUntil = expiry;
  // When the next timer is due; negative where the program does not wait for it.
  enter("processTimers", (next) => {
    isAwaited = next > 0;
    expiry = next === 0 ? Infinity : Math.abs(next);
    wait();
  });
}

let immediate;
function awaitImmediates() {
  immediate ??= setTimeout(runImmediates, 0);
}
const isImmediateAwaited = () => immediateInfo[requireBuiltin("internal/timers").immediateInfoFields.kRefCount] > 0;
function runImmediates() {
  immediate = undefined;
  // Those the program does not wait for run too while it waits for something else.
  if (!isAwaited && !isImmediateAwaited()) return;
  enter("processImmediate", () => {
    if (isImmediateAwaited()) awaitImmediates();
  });
}

Object.assign(module.exports, {
  immediateInfo,
  timeoutInfo: new Int32Array(1),
  getLibuvNow: now,
  scheduleTimer(milliseconds) {
    expiry = now() + milliseconds;
    wait();
  },
  toggleTimerRef(isRef) {
    isAwaited = isRef;
    wait();
  },
  toggleImmediateRef(isRef) {
    if (isRef) awaitImmediates();
  },
});
absent(module.exports, ["setupTimers"]);
