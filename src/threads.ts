// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9566) Lends a program that was compiled with `threads: true` more threads for its long loops:
 *
 *     const program = await WebAssembly.instantiate(bytes);
 *     const helpers = await startHelpers(program);
 *     program.instance.exports.render();   // the same result, sooner
 *
 * This is the `/threads` entry point of `@loopdive/js2`.
 *
 * @module
 */
import { getSyncNodeLoader } from "./env.js";
import {
  HELP,
  HELPERS_IMPORT,
  HELPERS_MEMORY,
  HELPERS_PRESENT,
  HELPERS_SECTION,
  HELPERS_WANTED,
  LOOP_NUMBER,
} from "./shared/contracts/loop-helpers-abi.js";

/**
 * (#10123) Runs a WASI command that starts others with `new Worker` of `node:worker_threads`, in Node:
 *
 *     process.exitCode = runCommand(readFileSync("app.wasm"), { args: ["app"], env: process.env });
 */
export { runCommand } from "./wasi/host/thread-cluster.js";
export type { CommandSurroundings } from "./wasi/host/wasi-command.js";

/** What `WebAssembly.instantiate` answers for the bytes of a program. */
export interface ThreadedProgram {
  readonly module: WebAssembly.Module;
  readonly instance: WebAssembly.Instance;
}

export interface LoopHelpers {
  /** How many threads help: none if the program has no loop for them, or the host shares no memory or starts none. */
  readonly count: number;
  /** Lets them go. The program goes on without them. Call it from the thread that runs the program. */
  stop(): void;
}

/** What a helper gets from the thread that starts it. */
interface Loan {
  readonly module: WebAssembly.Module;
  readonly memory: WebAssembly.Memory;
}

interface Host {
  readonly processors: number;
  /** Starts a thread, and is done once that helps. */
  start(loan: Loan): Promise<void>;
}

/** What a helper does with a `loan`. Between two calls of `HELP` the engine can put faster code in its place. */
const HELPING = `
  const { exports } = new WebAssembly.Instance(loan.module, { "${HELPERS_IMPORT}": { memory: loan.memory } });
  tell();
  while (exports["${HELP}"]());`;

/**
 * Starts up to `most` threads that wait for the program's long loops and run a part of each. Meanwhile they sleep, and they
 * do not keep Node running. Without `most` there is one for each processor but the program's own.
 */
export async function startHelpers({ module, instance }: ThreadedProgram, most?: number): Promise<LoopHelpers> {
  const [helping] = WebAssembly.Module.customSections(module, HELPERS_SECTION);
  // A page has to be isolated from other origins before it may share memory with its workers.
  if (!helping || (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === false)
    return { count: 0, stop: () => {} };
  const load = getSyncNodeLoader();
  const host = load ? nodeHost(load) : webHost();
  const memory = instance.exports[HELPERS_MEMORY] as WebAssembly.Memory;
  const loan: Loan = { module: await WebAssembly.compile(helping), memory };
  const add = (address: number, number: number): void => {
    Atomics.add(new Int32Array(memory.buffer, address, 1), 0, number);
  };
  const starts = await Promise.allSettled(Array.from({ length: most ?? host.processors - 1 }, () => host.start(loan)));
  const count = starts.filter(({ status }) => status === "fulfilled").length;
  // In this order: a helper that finds more present than wanted leaves.
  add(HELPERS_WANTED, count);
  add(HELPERS_PRESENT, count);
  let wanted = count;
  const stop = (): void => {
    add(HELPERS_WANTED, -wanted);
    wanted = 0;
    add(LOOP_NUMBER, 1);
    Atomics.notify(new Int32Array(memory.buffer, LOOP_NUMBER, 1), 0);
  };
  return { count, stop };
}

function nodeHost(load: (name: string) => unknown): Host {
  const { Worker } = load("node:worker_threads") as typeof import("node:worker_threads");
  const { availableParallelism } = load("node:os") as typeof import("node:os");
  const script = `
  const { workerData: loan, parentPort } = require("node:worker_threads");
  const tell = () => parentPort.postMessage(0);${HELPING}`;
  return {
    processors: availableParallelism(),
    start: (workerData) =>
      new Promise((resolve, reject) => {
        const worker = new Worker(script, { eval: true, workerData });
        worker.once("error", reject);
        worker.once("exit", reject);
        worker.once("message", () => {
          worker.unref();
          resolve();
        });
      }),
  };
}

function webHost(): Host {
  const script = `
  const tell = () => postMessage(0);
  onmessage = ({ data: loan }) => {${HELPING}
    close();
  };`;
  return {
    processors: navigator.hardwareConcurrency,
    start: (loan) =>
      new Promise((resolve, reject) => {
        const url = URL.createObjectURL(new Blob([script], { type: "text/javascript" }));
        const worker = new Worker(url);
        worker.onerror = reject;
        worker.onmessage = () => {
          URL.revokeObjectURL(url);
          resolve();
        };
        worker.postMessage(loan);
      }),
  };
}
