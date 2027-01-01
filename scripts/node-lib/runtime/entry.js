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
  let hasEnded = false;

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

  function end(code, error) {
    if (hasEnded) return;
    hasEnded = true;
    if (arguments.length === 1) onEnd(code);
    else onEnd(code, error);
  }

  function exit() {
    if (!process._exiting) {
      process._exiting = true;
      emit("exit", exitCode ?? 0);
    }
    end(exitCode);
  }

  /** An error that neither capture nor a listener takes ends the program. */
  function fail(error, origin) {
    if (hasEnded) return;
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
    if (code) end(code, error);
    else end(code);
  }

  /** Whether `part` ends without an error. */
  function run(part) {
    try {
      part();
      return true;
    } catch (error) {
      fail(error, "uncaughtException");
      return false;
    }
  }

  /** Runs `part` again after each error that a listener took, as an error leaves the rest of the work undone. */
  library.runThrough = (part) => {
    let errorCount = 0;
    while (!hasEnded && !run(part)) errorCount++;
    return errorCount === 0;
  };

  function runQueues() {
    const { task_queue } = library.loadedBindings;
    do {
      __js2wasm_run_jobs();
    } while (task_queue?.exports.endEntry());
  }

  // A callback can return while the entry module is still awaiting its result.
  const isIdle = () => !hasEnded && !library.evaluatingModules && !library.loadedBindings.timers?.exports.isWaiting();

  // Node listens for rejections from its start (`setupTaskQueue`).
  const taskQueues = "internal/process/task_queues";
  if (taskQueues in library.builtins) requireBuiltin(taskQueues).setupTaskQueue();

  /** Runs `part`, which calls the program once, and what that leaves in its queues; answers whether no error came. */
  library.call = (part) => {
    if (hasEnded) return false;
    const isWhole = run(() => {
      try {
        part();
      } finally {
        library.loadedBindings.async_wrap?.exports.clearAsyncIdStack();
      }
      // The callbacks of `nextTick` come before the reactions of promises.
      library.loadedBindings.task_queue?.exports.endEntry();
    });
    return library.runThrough(runQueues) && isWhole;
  };
  /** The same for all that the system does at once; the program ends after it if it waits for nothing. */
  library.enter = (part) => {
    library.call(part);
    if (!isIdle()) return;
    run(() => {
      emit("beforeExit", exitCode ?? 0);
      runQueues();
    });
    if (isIdle()) run(exit);
  };

  /** Nothing of the program runs after its end. What it does where it catches this error, nobody hears of. */
  function stopAfterEnd() {
    if (hasEnded) throw new Error("the program has ended");
  }

  library.fail = (error, origin) => {
    fail(error, origin);
    stopAfterEnd();
  };

  process.umask = (mask = library.fileMask) => {
    const before = library.fileMask;
    library.fileMask = requireBuiltin("internal/validators").parseFileMode(mask, "mask") & 0o777;
    return before;
  };

  process.chdir = (directory) => {
    requireBuiltin("internal/validators").validateString(directory, "directory");
    const { answer } = library.internalBinding("fs/answers");
    answer([], "chdir", [process.cwd(), directory], () => {
      library.cwd = library.internalBinding("fs/files").directoryPath(directory);
    });
  };

  process.exit = function exitProgram(code) {
    if (arguments.length > 0) process.exitCode = code;
    exit();
    stopAfterEnd();
  };
};
