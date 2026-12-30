// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Node keeps every timer of a program in lists of its own and asks libuv for one wake-up at a time. Here that wake-up is
// a `setTimeout` of js2 (`src/stdlib/timers`), which also waits only while something counts.
// Spelled like this js2 sees which of its libraries the program needs.
const setTimeout = globalThis.setTimeout;
const setImmediate = globalThis.setImmediate;
const setInterval = globalThis.setInterval;
const clearTimeout = globalThis.clearTimeout;
/** Without a host that tells the time, `Date.now()` stands still: what was waited for has passed all the same. */
let waitedUntil = 0;
const now = () => Math.max(waitedUntil, requireBuiltin("internal/perf/utils").now());

const immediateInfo = new Uint32Array(3);
/** What holds the stores of every `AsyncLocalStorage`, where the program has any. */
const contextFrame = () => requireBuiltin.library.loadedBindings.async_context_frame?.exports;
/** Enters the program with `part`, which finds the stores that `frame` holds; what comes after it finds none. */
function enterIn(frame, part) {
  requireBuiltin.library.enter(() => {
    contextFrame()?.setContinuationPreservedEmbedderData(frame);
    try {
      part();
    } finally {
      contextFrame()?.setContinuationPreservedEmbedderData(undefined);
    }
  });
}

let callbacks;
/** Calls Node's function `name` as an entry into the program; it goes on with the next callback after one that throws. */
function enter(name, settle) {
  const { runNextTicks } = requireBuiltin("internal/process/task_queues").setupTaskQueue();
  callbacks ??= requireBuiltin("internal/timers").getTimerCallbacks(runNextTicks);
  enterIn(undefined, () => requireBuiltin.library.runThrough(() => settle(callbacks[name](now()))));
}

let timer;
/** When the timer is due, also while nothing waits for it. */
let expiry = Infinity;
let isAwaited = false;
/** What `handle_wrap.js` keeps the program waiting for. */
const activeHandles = new Set();
let onHandles;
/** Whether the program goes on whatever the timers are, so that also those it does not wait for become due. */
const isKept = () => isAwaited || activeHandles.size > 0;
function wait() {
  clearTimeout(timer);
  if (expiry === Infinity) return;
  timer = requireBuiltin.library.internalJob(() => setTimeout(expire, Math.max(expiry - now(), 1)));
  // It still becomes due while a timer of js2's own keeps the program going.
  if (!isKept()) timer.unref();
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

/** What ends an operation of the system, with its frame (`completer`). Node calls these before the immediates. */
const completions = [];
let flushDestroyed;
let immediate;
function awaitImmediates() {
  // Not a timeout of 0, for which a host waits a whole millisecond.
  immediate ??= requireBuiltin.library.internalJob(() => setImmediate(runImmediates));
}
/** The number of immediates that the program waits for lies there, `kRefCount` of a file that not every program has. */
const REF_COUNT = 1;
const isImmediateAwaited = () => immediateInfo[REF_COUNT] > 0;
function runImmediates() {
  immediate = undefined;
  // One at a time, as the program waits for the rest of them; those that come meanwhile have their turn later.
  for (let count = completions.length; count > 0; count--) {
    enterIn(...completions.shift());
    // Commands without the process entry still need the microtask checkpoint between I/O callbacks.
    __js2wasm_run_jobs();
  }
  // Node drains destroy hooks after I/O and its jobs, before immediates and the next batch of I/O.
  if (flushDestroyed) {
    const flush = flushDestroyed;
    flushDestroyed = undefined;
    enterIn(undefined, flush);
  }
  // Those the program does not wait for run too while it waits for something else.
  if (!isKept() && !isImmediateAwaited()) return;
  enter("processImmediate", () => {
    if (isImmediateAwaited()) awaitImmediates();
  });
}

/** Calls `completion` as an entry into the program, once the current one and its queues have ended. */
function completeIn(frame, completion) {
  completions.push([frame, completion]);
  awaitImmediates();
}
/** `complete` for an operation or a handle that begins now: with the stores that every `AsyncLocalStorage` has now. */
function completer() {
  const frame = contextFrame()?.getContinuationPreservedEmbedderData();
  return (completion) => completeIn(frame, completion);
}

Object.assign(module.exports, {
  immediateInfo,
  timeoutInfo: new Int32Array(1),
  getLibuvNow: now,
  /** js2's own, whose names on the global object can be Node's later. */
  setImmediate,
  setInterval,
  setTimeout,
  /** For `entry.js`: whether the program goes on when its queues are empty. */
  isWaiting: () =>
    (isAwaited && expiry !== Infinity) ||
    completions.length > 0 ||
    !!flushDestroyed ||
    activeHandles.size > 0 ||
    isImmediateAwaited(),
  afterPoll(flush) {
    flushDestroyed = flush;
    awaitImmediates();
  },
  completer,
  /** Ends an operation that began now. */
  complete: (completion) => completer()(completion),
  /** For what the system does by itself: without stores. */
  completeForSystem: (completion) => completeIn(undefined, completion),
  /** Whether the program waits for `handle`. */
  setHandleActive(handle, isActive) {
    const wasKept = isKept();
    if (isActive) activeHandles.add(handle);
    else activeHandles.delete(handle);
    if (isKept() !== wasKept) wait();
    onHandles?.(activeHandles.size > 0);
  },
  /** Calls `callback` now and after each change with whether the program waits for any handle. */
  watchHandles(callback) {
    onHandles = callback;
    callback(activeHandles.size > 0);
  },
  /** A timer that is none of the program's; `callback` runs as an entry into it. */
  setSystemTimer: (callback, milliseconds) =>
    requireBuiltin.library.internalJob(() => setTimeout(() => enterIn(undefined, callback), milliseconds)),
  clearSystemTimer: clearTimeout,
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
