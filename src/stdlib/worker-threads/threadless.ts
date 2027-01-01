// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10925) `node:worker_threads` in a program for Node that no command host runs: packages load it for its channels and
 * to ask whether they are the main thread, and nothing starts another one.
 */
import { KEPT } from "../web/cloneable.js";
import { MessageChannel, MessagePort, TAKE } from "../web/message-port.js";
import { globalValue, isObject } from "../web/values.js";

class Worker {
  constructor() {
    throw new Error("This program cannot start a Worker: js2 has threads only in a command for WASI");
  }
}

function receiveMessageOnPort(port: unknown): { readonly message: unknown } | undefined {
  if (!(port instanceof MessagePort))
    throw Object.assign(new TypeError('The "port" argument must be a MessagePort instance'), {
      code: "ERR_INVALID_ARG_TYPE",
    });
  const taken = port[TAKE]();
  return taken && { message: taken.value };
}

const keepFrom = (kept: WeakSet<object>, value: unknown): void => {
  if (isObject(value)) kept.add(value);
};

/** What a thread would give to those that it starts. */
const environment = new Map<unknown, unknown>();

const threadless = {
  Worker,
  MessageChannel,
  MessagePort,
  receiveMessageOnPort,
  isMainThread: true,
  isInternalThread: false,
  parentPort: null,
  workerData: null,
  threadId: 0,
  threadName: "",
  resourceLimits: {},
  SHARE_ENV: Symbol.for("nodejs.worker_threads.SHARE_ENV"),
  markAsUncloneable: (value: unknown) => keepFrom(KEPT.fromClones, value),
  markAsUntransferable: (value: unknown) => keepFrom(KEPT.fromTransfer, value),
  isMarkedAsUntransferable: (value: unknown) => isObject(value) && KEPT.fromTransfer.has(value),
  getEnvironmentData: (key: unknown) => environment.get(key),
  setEnvironmentData(key: unknown, value: unknown): void {
    if (value === undefined) environment.delete(key);
    else environment.set(key, value);
  },
};

Object.defineProperty(globalThis, "__js2wasm_threadless", globalValue(threadless));
