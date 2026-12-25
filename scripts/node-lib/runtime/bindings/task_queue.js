// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
const binding = module.exports;
let runTicks;
let isScheduled = 0;
/**
 * Node's C++ runs the callbacks of `nextTick` after each entry into the program, before the reactions of promises: the
 * script (`commonjs.js`) and the timers end with `endEntry`. A callback that a reaction schedules runs when no reaction
 * is left, which is when js2 looks for a wait that is over.
 */
binding.endEntry = () => {
  if (isScheduled) runTicks();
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
    if (value && !isScheduled) waitAsync(place, 0, 0, SHORTEST_WAIT).value.then(binding.endEntry);
    isScheduled = value;
  },
  /** js2 does not watch for rejections that nobody handles, so Node's file never hears of one. */
  1: 0,
};
binding.promiseRejectEvents = {
  kPromiseRejectWithNoHandler: 0,
  kPromiseHandlerAddedAfterReject: 1,
  kPromiseResolveAfterResolved: 2,
  kPromiseRejectAfterResolved: 3,
};
binding.setPromiseRejectCallback = () => {};
binding.setTickCallback = (callback) => {
  runTicks = callback;
};
binding.runMicrotasks = () => __js2wasm_run_jobs();
binding.enqueueMicrotask = (callback) => {
  Promise.resolve().then(() => callback());
};
