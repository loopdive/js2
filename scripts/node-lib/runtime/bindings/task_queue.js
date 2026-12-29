// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
const binding = module.exports;
let runTicks;
let isScheduled = 0;
/**
 * Node's C++ runs the callbacks of `nextTick` after each entry into the program, before the reactions of promises: the
 * script (`commonjs.js`) and the timers end with `endEntry`. A callback that a reaction schedules runs when no reaction
 * is left, which is when js2 looks for a wait that is over. Rejections that nobody handled by then end the program there.
 */
binding.endEntry = () => {
  if (!isScheduled && !binding.tickInfo[1]) return false;
  runTicks();
  return true;
};
const { waitAsync } = Atomics;
const place = new Int32Array(new SharedArrayBuffer(4));
const SHORTEST_WAIT = 1e-6;
// `Environment::TickInfo::Fields`.
binding.tickInfo = {
  get 0() {
    return isScheduled;
  },
  set 0(value) {
    if (value && !isScheduled)
      requireBuiltin.library.internalJob(() => waitAsync(place, 0, 0, SHORTEST_WAIT).value.then(binding.endEntry));
    isScheduled = value;
  },
  /** Whether Node's file knows of a rejection that nobody handles. */
  1: 0,
};
binding.promiseRejectEvents = {
  kPromiseRejectWithNoHandler: 0,
  kPromiseHandlerAddedAfterReject: 1,
  kPromiseRejectAfterResolved: 2,
  kPromiseResolveAfterResolved: 3,
};
const unhandled = new WeakSet();
const { then } = Promise.prototype;
binding.setPromiseRejectCallback = (callback) => {
  const { kPromiseRejectWithNoHandler, kPromiseHandlerAddedAfterReject } = binding.promiseRejectEvents;
  __js2wasm_track_rejections((promise, isHandled) => {
    // js2 tells of each reaction to a rejected promise.
    if (isHandled && !unhandled.delete(promise)) return;
    if (isHandled) callback(kPromiseHandlerAddedAfterReject, promise);
    else {
      // `entry.js` ends the program for it where no listener takes it; js2 must not do so before.
      if (requireBuiltin.library.enter)
        requireBuiltin.library.internalJob(() => Reflect.apply(then, promise, [undefined, () => {}]));
      unhandled.add(promise);
      const reason = __js2wasm_slot(promise, "promiseResult");
      // By this property, which V8 gives each error, Node's file tells an error from another reason.
      if (Error.isError(reason) && !Object.hasOwn(reason, "stack")) Error.captureStackTrace(reason);
      callback(kPromiseRejectWithNoHandler, promise, reason);
    }
  });
};
binding.setTickCallback = (callback) => {
  runTicks = callback;
};
binding.runMicrotasks = () => __js2wasm_run_jobs();
binding.enqueueMicrotask = (callback) => {
  requireBuiltin.library.internalJob(() => Promise.resolve().then(() => callback()));
};
