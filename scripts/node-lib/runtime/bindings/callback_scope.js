// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * How the system calls the program (`InternalCallbackScope`, `AsyncWrap::MakeCallback`): with the stores of every
 * `AsyncLocalStorage` that the called operation began with, and with the program's queues run at the end.
 */
const { library } = requireBuiltin;
/** What holds the stores, where the program has any. */
const contextFrame = () => library.loadedBindings.async_context_frame?.exports;
const currentFrame = () => contextFrame()?.getContinuationPreservedEmbedderData();

function withFrame(frame, part) {
  const before = currentFrame();
  contextFrame()?.setContinuationPreservedEmbedderData(frame);
  try {
    return part();
  } finally {
    contextFrame()?.setContinuationPreservedEmbedderData(before);
  }
}

/** Whether nothing of the program is on the stack, so that its queues run after each callback and not after them all. */
let isAtLoop = false;
/** Runs `part`, which calls the program more than once from a completion of the system. */
function fromLoop(part) {
  isAtLoop = true;
  try {
    part();
  } finally {
    isAtLoop = false;
  }
}

/** Calls the program's `callback`; answers undefined where it throws and a listener takes the error. */
function call(frame, callback, receiver, ...args) {
  if (!isAtLoop) return withFrame(frame, () => Reflect.apply(callback, receiver, args));
  isAtLoop = false;
  try {
    let answer;
    library.call(() => withFrame(frame, () => (answer = Reflect.apply(callback, receiver, args))));
    return answer;
  } finally {
    isAtLoop = true;
  }
}

module.exports = { currentFrame, withFrame, fromLoop, call };
