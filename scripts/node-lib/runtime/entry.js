// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * What Node's C++ does around each entry into a program, the script or the callback of a timer
 * (`InternalCallbackScope`, `SpinEventLoop`, `TriggerUncaughtException`), and what ends the program. `onEnd` gets the
 * exit code, and the error that ended the program. `process` gets here what only a program asks of it.
 */
module.exports = function createEntry(requireBuiltin, onEnd) {
  const { library } = requireBuiltin;
  const { process } = library;
  library.hasEnded = false;

  // Until the program listens for its first event or replaces this function, no listener is there to be told.
  const { emit: untouchedEmit } = process;
  const emit = (event, code) => process.emit !== untouchedEmit && process.emit(event, code);

  /** As Node's own (`lib/internal/bootstrap/node.js`): a code is a whole number, or the text of one. */
  let exitCode;
  Object.defineProperty(process, "exitCode", {
    __proto__: null,
    get: () => exitCode,
    set(code) {
      if (code === null || code === undefined) {
        exitCode = undefined;
        return;
      }
      const value = typeof code === "string" && code !== "" ? Number(code) : code;
      const input = typeof code === "string" && Number.isNaN(value) ? code : value;
      requireBuiltin("internal/validators").validateInteger(input, "code");
      exitCode = input | 0;
    },
    enumerable: true,
    configurable: false,
  });

  function end(code, ...error) {
    if (library.hasEnded) return;
    library.hasEnded = true;
    onEnd(code, ...error);
  }

  function exit() {
    if (!process._exiting) {
      process._exiting = true;
      emit("exit", exitCode ?? 0);
    }
    end(exitCode);
  }

  /** An error that neither capture nor a listener takes ends the program. */
  library.takeError = (error, origin) => {
    if (library.hasEnded) return;
    try {
      if (process.emit !== untouchedEmit) process.emit("uncaughtExceptionMonitor", error, origin);
      // The monitor may have installed or removed the callback.
      const state = library.exceptionHandlerState;
      if (state !== undefined && state.captureFn !== null) {
        state.captureFn(error);
        return;
      }
      if (process.emit !== untouchedEmit && process.emit("uncaughtException", error, origin)) return;
    } catch (listenerError) {
      const { kExceptionInFatalExceptionHandler } = library.internalBinding("errors").exitCodes;
      end(kExceptionInFatalExceptionHandler, listenerError);
      return;
    }
    if (!process._exiting) {
      process._exiting = true;
      exitCode = 1;
      try {
        emit("exit", 1);
      } catch {
        // Node drops an error thrown here.
      }
    }
    // A listener of `exit` can have set another one.
    const code = exitCode ?? 1;
    end(code, ...(code ? [error] : []));
  };

  library.runQueues = () => {
    const { task_queue } = library.loadedBindings;
    do {
      __js2wasm_run_jobs();
    } while (task_queue?.exports.endEntry());
  };

  // A callback can return while the entry module is still awaiting its result.
  const isIdle = () =>
    !library.hasEnded && !library.evaluatingModules && !library.loadedBindings.timers?.exports.isWaiting();

  // Node listens for rejections from its start (`setupTaskQueue`).
  const taskQueues = "internal/process/task_queues";
  if (taskQueues in library.builtins) requireBuiltin(taskQueues).setupTaskQueue();

  /** `library.call` for all that the system does at once; the program ends after it if it waits for nothing. */
  library.enter = (part) => {
    library.call(part);
    if (!isIdle()) return;
    library.run(() => {
      emit("beforeExit", exitCode ?? 0);
      library.runQueues();
    });
    if (isIdle()) library.run(exit);
  };

  /** Nothing of the program runs after its end. What it does where it catches this error, nobody hears of. */
  library.stopAfterEnd = () => {
    if (library.hasEnded) throw new Error("the program has ended");
  };

  process.exit = function exitProgram(code) {
    if (arguments.length > 0) process.exitCode = code;
    exit();
    library.stopAfterEnd();
  };
};
