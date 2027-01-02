// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
const binding = module.exports;
const { library } = requireBuiltin;
let runTicks;
let isScheduled = 0;
let hasRejection = 0;
/**
 * Node's C++ runs the callbacks of `nextTick` after each entry into the program, before the reactions of promises: the
 * script (`commonjs.js`) and the timers end with `endEntry`. A callback that a reaction schedules runs when no reaction
 * is left, which is when js2 looks for a wait that is over. Rejections that nobody handled by then end the program there.
 */
binding.endEntry = () => {
  if (!isScheduled && !hasRejection) return false;
  runTicks();
  return true;
};
const { waitAsync } = Atomics;
const place = new Int32Array(new SharedArrayBuffer(4));
const SHORTEST_WAIT = 1e-6;
const runScheduled = () => library.runThrough(binding.endEntry);
const schedule = () => library.internalJob(() => waitAsync(place, 0, 0, SHORTEST_WAIT).value.then(runScheduled));
// `Environment::TickInfo::Fields`.
binding.tickInfo = {
  get 0() {
    return isScheduled;
  },
  set 0(value) {
    if (value && !isScheduled) schedule();
    isScheduled = value;
  },
  /** Whether Node's file knows of a rejection that nobody handles. */
  get 1() {
    return hasRejection;
  },
  set 1(value) {
    if (value && !hasRejection) schedule();
    hasRejection = value;
  },
};
binding.promiseRejectEvents = {
  kPromiseRejectWithNoHandler: 0,
  kPromiseHandlerAddedAfterReject: 1,
  kPromiseRejectAfterResolved: 2,
  kPromiseResolveAfterResolved: 3,
};
const unhandled = new WeakSet();
// As they are before the program, which can replace them.
const OwnPromise = Promise;
const { reject } = OwnPromise;
const { then } = OwnPromise.prototype;
let isLeaving = false;
// Without `entry.js` an uncaught error goes to what runs the program, as a rejection that only js2 hears of. Thrown here,
// it would end the callbacks that still wait.
library.takeError ??= (error) => {
  isLeaving = true;
  try {
    library.internalJob(() => Reflect.apply(reject, OwnPromise, [error]));
  } finally {
    isLeaving = false;
  }
};
binding.setPromiseRejectCallback = (callback) => {
  const { kPromiseRejectWithNoHandler, kPromiseHandlerAddedAfterReject } = binding.promiseRejectEvents;
  __js2wasm_track_rejections((promise, isHandled) => {
    if (isLeaving) return;
    // js2 tells of each reaction to a rejected promise.
    if (isHandled && !unhandled.delete(promise)) return;
    if (isHandled) callback(kPromiseHandlerAddedAfterReject, promise);
    else {
      // Where no listener takes it, `takeError` gets it; js2 must not report it before.
      library.internalJob(() => Reflect.apply(then, promise, [undefined, () => {}]));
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
  library.internalJob(() => Promise.resolve().then(() => callback()));
};
