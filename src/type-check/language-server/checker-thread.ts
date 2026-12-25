// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) Checks files in a thread of its own, so that the server can answer meanwhile, and ends a check whose text is
// out of date: a large file takes seconds, and the next key press makes the result useless.
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { type TypeCheck, checkTypes } from "../check-types.js";

interface Job {
  readonly id: number;
  readonly fileName: string;
  readonly text: string;
  /** Not 0 once nobody wants the result. */
  readonly cancelled: Int32Array;
}

interface Done {
  readonly id: number;
  readonly check?: TypeCheck;
  readonly error?: string;
}

const ROLE = "js2wasm type checker";

export interface RunningCheck {
  /** Undefined where the check was cancelled. */
  readonly result: Promise<TypeCheck | undefined>;
  cancel(): void;
}

export class CheckerThread {
  readonly #worker = new Worker(new URL(import.meta.url), { workerData: ROLE });
  readonly #waiting = new Map<number, (done: Done) => void>();
  #ids = 0;

  constructor(onExit: (error: Error) => void) {
    this.#worker.on("message", (done: Done) => {
      this.#waiting.get(done.id)?.(done);
      this.#waiting.delete(done.id);
    });
    this.#worker.on("error", onExit);
  }

  check(fileName: string, text: string): RunningCheck {
    const id = ++this.#ids;
    const cancelled = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
    const result = new Promise<TypeCheck | undefined>((resolve, reject) => {
      this.#waiting.set(id, ({ check, error }) => (error === undefined ? resolve(check) : reject(new Error(error))));
    });
    this.#worker.postMessage({ id, fileName, text, cancelled } satisfies Job);
    return { result, cancel: () => void Atomics.store(cancelled, 0, 1) };
  }

  async stop(): Promise<void> {
    await this.#worker.terminate();
  }
}

if (!isMainThread && workerData === ROLE)
  parentPort!.on("message", ({ id, fileName, text, cancelled }: Job) => {
    const isWanted = (): boolean => Atomics.load(cancelled, 0) === 0;
    try {
      parentPort!.postMessage({
        id,
        check: isWanted() ? checkTypes(fileName, text, isWanted) : undefined,
      });
    } catch (error) {
      parentPort!.postMessage({ id, error: (error as Error).message });
    }
  });
