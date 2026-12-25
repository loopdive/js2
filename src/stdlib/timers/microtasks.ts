// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9257) `queueMicrotask`: a promise job. What the callback throws nobody handles, as in node. */

const settled = Promise.resolve();
const { then } = Promise.prototype;
const { apply } = Reflect;

globalThis.queueMicrotask = function queueMicrotask(callback: () => void) {
  if (typeof callback !== "function") throw new TypeError('The "callback" argument must be of type function.');
  apply(then, settled, [
    () => {
      callback();
    },
  ]);
};

export {};
