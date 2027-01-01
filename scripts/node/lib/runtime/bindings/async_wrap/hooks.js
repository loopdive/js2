// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// The engine's timer waits, tick wakeups and bookkeeping reactions stand in for native operations.
// Mark only the promises created while scheduling. The callbacks themselves run with observation on.
const internal = new WeakSet();
let scheduling = false;
requireBuiltin.library.internalJob = (schedule) => {
  const previous = scheduling;
  scheduling = true;
  try {
    return schedule();
  } finally {
    scheduling = previous;
  }
};

const visible = (hook) =>
  hook &&
  ((promise) => {
    if (!internal.has(promise)) hook(promise);
  });
module.exports.set = (init, before, after, settled) => {
  const observe = (promise, parent) => {
    if (scheduling) internal.add(promise);
    else init?.(promise, parent);
  };
  __js2wasm_promise_hooks(
    init || before || after || settled ? observe : undefined,
    visible(before),
    visible(after),
    visible(settled),
  );
};
