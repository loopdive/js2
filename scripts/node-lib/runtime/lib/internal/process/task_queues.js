// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Node's file needs the async hooks, so only a program with `timers` has it, as every command with Node's
// `process`. js2 has one queue, of promises: a callback
// runs after the reactions that are due by then, where Node runs it before them. It is no part of `process.js`, so that
// only a program that may call it has work the runner of Node's tests cannot see end (`scripts/node-tests/`).
module.exports.setupTaskQueue = () => ({
  nextTick(callback, ...args) {
    Promise.resolve().then(() => callback(...args));
  },
});
absent(module.exports, ["queueMicrotask"]);
