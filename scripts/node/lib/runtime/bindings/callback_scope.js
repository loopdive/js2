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

/**
 * Who runs: the system, which calls the program more than once and lets its queues run after each callback; or the
 * program, whose queues wait until it is done. Undefined where a completion calls it only once and ends with it.
 */
const [SYSTEM, PROGRAM] = [1, 2];
let running;

function runAs(who, part) {
  const before = running;
  running = who;
  try {
    return part();
  } finally {
    running = before;
  }
}
/** Runs `part`, a completion of the system, unless the program itself has led to it. */
const fromLoop = (part) => (running === PROGRAM ? part() : runAs(SYSTEM, part));
/** Runs `part`, which is the program, or what it calls. Its queues wait, and its errors go to the caller. */
const inProgram = (part) => runAs(PROGRAM, part);

/** Calls the program with `part`; false where that, or what it left in the queues, throws and a listener takes the error. */
function enterProgram(frame, part) {
  const isFromLoop = running === SYSTEM;
  const inFrame = () => withFrame(frame, part);
  return inProgram(() => {
    if (isFromLoop) return library.call(inFrame);
    inFrame();
    return true;
  });
}
/** The same for its `callback`; answers what that does, undefined where it throws. */
function call(frame, callback, receiver, ...args) {
  let answer;
  enterProgram(frame, () => (answer = Reflect.apply(callback, receiver, args)));
  return answer;
}

module.exports = { currentFrame, withFrame, fromLoop, inProgram, enterProgram, call };
