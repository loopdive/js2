// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10123) How a program starts others on threads of their own, and what its host does for that. The programs lie in the
 * module that starts them, each a module of its own. All numbers of a thread are in its record, a block of the shared memory:
 * whoever started it reads there how it ended, and both sides find their messages there (`src/stdlib/worker-threads`).
 */

/** The custom section of a module with a program that it can start. The first of them is program 0. */
export const THREAD_PROGRAM_SECTION = "js2:program";

/** The custom section of such a module with the module of `shared-bytes.ts`. */
export const SHARED_BYTES_SECTION = "js2:shared-bytes";

/** The two built-in spellings that the command resolver and worker pass share. */
export const isWorkerThreadsModule = (name: string): boolean =>
  name === "worker_threads" || name === "node:worker_threads";

/** The global of a program that holds what `node:worker_threads` exports, and its members. */
export const WORKER_THREADS_GLOBAL = "__js2wasm_worker_threads";
export const WORKER_THREADS_NAMES: readonly string[] = [
  "Worker",
  "MessagePort",
  "isMainThread",
  "parentPort",
  "threadId",
  "workerData",
];

/** (#10925) What an import of the module becomes: a global, and the members it has. */
export interface WorkerThreadsModule {
  readonly global: string;
  readonly names: readonly string[];
}
export const COMMAND_WORKER_THREADS: WorkerThreadsModule = {
  global: WORKER_THREADS_GLOBAL,
  names: WORKER_THREADS_NAMES,
};
/** That of a program for Node which no command host runs, so that it has one thread alone (`stdlib/worker-threads/threadless.ts`). */
export const THREADLESS_WORKER_THREADS: WorkerThreadsModule = {
  global: "__js2wasm_threadless",
  names: [
    ...WORKER_THREADS_NAMES,
    ..."MessageChannel SHARE_ENV getEnvironmentData isInternalThread isMarkedAsUntransferable".split(" "),
    ..."markAsUncloneable markAsUntransferable receiveMessageOnPort resourceLimits setEnvironmentData threadName".split(
      " ",
    ),
  ],
};

/** The import of a program that asks, and the contract whose body calls it. */
export const THREAD_HOST_IMPORT = "js2:threads";
export const THREAD_HOST_FUNCTION = "ask";
export const THREAD_HOST_CONTRACT = "js.object.ask-threads";

/** `ask(question, thread, value) -> answer`. A thread is named by its record. */
export const THREAD_QUESTION = Object.freeze({
  /** The record of the thread that asks; 0 for the one that the host started itself. */
  self: 0,
  /** Starts the program number `value` on a new thread. Its number, or 0 where the host cannot. */
  start: 1,
  /** Ends the thread wherever it is, with the exit code `value`. */
  end: 2,
  /** Nobody uses the block `thread` any more. */
  release: 3,
  /** The number of the thread that asks: 0 for the one that the host started itself. */
  number: 4,
  /** Start an embedded file. value points to a word count followed by that many UTF-16 JSON units. */
  startFile: 5,
} as const);

/** Where a WASI command that is such a thread writes, in place of the error stream, what it threw and nobody caught. */
export const THREAD_ERROR_STREAM = 1000;

/** So many can run at once. */
export const MOST_THREADS = 4096;

/** The places of a thread's record, in bytes from its beginning. `shared-bytes.ts` itself reads the first two. */
export const THREAD_PLACES = Object.freeze({
  /** Changes when one of its waiters is woken. */
  mail: 0,
  /** 1 once it has been stopped. */
  stopped: 4,
  /** 0 as long as it runs, then its exit code + 1, which the host writes last. */
  ended: 8,
  /** The error that nobody caught: 0, or a block with its text in UTF-16. */
  error: 12,
  /** The newest message to the thread and from it, a block that begins with the one before; 0 without one, 1 as well. */
  toThread: 16,
  fromThread: 20,
  /** 1 once no host touches the record any more, so that its block can be used again. */
  left: 24,
} as const);
export const THREAD_RECORD_SIZE = 28;
