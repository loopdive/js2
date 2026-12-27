// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10123) The host of a program that starts others (`src/shared/contracts/thread-host.ts`), in Node. Each runs in a worker
 * thread, whose code is the text of functions (`CODE` below), which may use nothing from outside. Every thread is a host for those that it starts, because the one that started it may be asleep.
 */
import { getSyncNodeLoader } from "../env.js";
import { SHARED_BYTES_IMPORT, SHARED_BYTES_PAGES } from "../shared/contracts/shared-bytes.js";
import { EMBEDDER_CLOCK, EMBEDDER_MONOTONIC_CLOCK } from "../shared/contracts/host-time.js";
import { EMBEDDER_RANDOM } from "../shared/contracts/host-random.js";
import {
  SHARED_BYTES_SECTION,
  THREAD_ERROR_STREAM,
  THREAD_HOST_FUNCTION,
  THREAD_HOST_IMPORT,
  THREAD_PLACES,
  THREAD_PROGRAM_SECTION,
  THREAD_QUESTION,
} from "../shared/contracts/thread-host.js";
import { type CommandSurroundings, runWasiCommand } from "./wasi-command.js";

const NAMES = {
  bytes: SHARED_BYTES_IMPORT,
  threads: THREAD_HOST_IMPORT,
  ask: THREAD_HOST_FUNCTION,
  programs: THREAD_PROGRAM_SECTION,
  question: THREAD_QUESTION,
  at: THREAD_PLACES,
  time: EMBEDDER_CLOCK.name,
  steadyTime: EMBEDDER_MONOTONIC_CLOCK.name,
  randomBits: EMBEDDER_RANDOM.name,
};

/** What a thread gets from the one that starts it. */
interface Thread {
  readonly names: typeof NAMES;
  readonly module: WebAssembly.Module;
  readonly bytesModule: WebAssembly.Module;
  readonly memory: WebAssembly.Memory;
  /** How many threads were started so far. */
  readonly count: Int32Array;
  /** Its record and its number, both 0 for the first thread. */
  readonly record: number;
  readonly number: number;
  /** What the program sees of the system if it is a WASI command. */
  readonly command: CommandSurroundings;
  readonly errorStream: typeof THREAD_ERROR_STREAM;
  /** The code of a thread. */
  readonly code: string;
}

type SharedBytes = Readonly<
  Record<"allocate" | "release" | "begin" | "stop" | "notify", (...args: number[]) => number>
>;

export interface HostedThreads {
  readonly imports: WebAssembly.Imports;
  /** Ends the threads that still run, and tells who waits for this one how it ended. */
  end(exitCode: number, error?: string): void;
}

function hostThreads(own: Thread, load: Load): HostedThreads {
  const { Worker } = load("node:worker_threads") as typeof import("node:worker_threads");
  const { names, memory, count } = own;
  const { question, at } = names;
  const bytes = new WebAssembly.Instance(own.bytesModule, { [names.bytes]: { memory } })
    .exports as unknown as SharedBytes;
  if (own.record) bytes.begin(own.record);
  const programs = WebAssembly.Module.customSections(own.module, names.programs);
  const modules: WebAssembly.Module[] = [];
  const workers = new Map<number, InstanceType<typeof Worker>>();
  const word = (address: number) => new Int32Array(memory.buffer, address, 1);

  const noteEnd = (record: number, exitCode: number, error: string): void => {
    bytes.stop(record);
    // From here on it is the host that calls them, which nobody stops.
    if (record === own.record) bytes.begin(0);
    if (Atomics.load(word(record + at.ended), 0) !== 0) return;
    if (error) {
      // A text is as long as its block, so that the block can be used again.
      const size = 2 ** Math.ceil(Math.log2(2 * error.length + 8)) - 8;
      const block = bytes.allocate(size, size);
      const units = new Uint16Array(memory.buffer, block, error.length);
      for (let index = 0; index < error.length; index++) units[index] = error.charCodeAt(index);
      Atomics.store(word(record + at.error), 0, block);
    }
    Atomics.compareExchange(word(record + at.ended), 0, 0, exitCode + 1);
    // Who is about to wait for a message sees that there is something else.
    Atomics.compareExchange(word(record + at.fromThread), 0, 0, 1);
    bytes.notify(record + at.fromThread, 1);
  };

  const start = (record: number, program: number): number => {
    const module = (modules[program] ??= new WebAssembly.Module(programs[program]!));
    const number = Atomics.add(count, 0, 1) + 1;
    const workerData: Thread = { ...own, module, record, number };
    const worker = new Worker(own.code, { eval: true, workerData });
    workers.set(record, worker);
    // It says itself how it ended, unless something ended it from outside. Then its record may belong to another one.
    const ended = (exitCode: number, error: string): void => {
      if (workers.get(record) !== worker) return;
      workers.delete(record);
      noteEnd(record, exitCode, error);
    };
    worker.on("exit", (exitCode) => ended(exitCode, ""));
    worker.on("error", (error) => ended(1, String(error)));
    return number;
  };

  const terminate = (record: number, exitCode: number): void => {
    const worker = workers.get(record);
    if (!worker) return;
    workers.delete(record);
    void worker.terminate();
    noteEnd(record, exitCode, "");
  };

  const ask = (asked: number, thread: number, value: number): number => {
    if (asked === question.self) return own.record;
    if (asked === question.number) return own.number;
    if (asked === question.start) return start(thread, value);
    if (asked === question.end) terminate(thread, value);
    if (asked === question.release) bytes.release(thread);
    return 0;
  };

  return {
    imports: {
      [names.bytes]: bytes as WebAssembly.ModuleImports,
      [names.threads]: { [names.ask]: ask },
      env: {
        [names.time]: () => Date.now(),
        [names.steadyTime]: () => performance.now(),
        [names.randomBits]: () => crypto.getRandomValues(new Uint32Array(1))[0]!,
      },
    },
    end(exitCode, error = "") {
      for (const record of workers.keys()) terminate(record, 1);
      if (own.record) noteEnd(own.record, exitCode, error);
    },
  };
}

/** Runs the program of a thread that another one started. */
function runThread(own: Thread, threads: HostedThreads, writeSync: typeof import("node:fs").writeSync): void {
  type Reader = (...operands: unknown[]) => number;
  const { exports } = new WebAssembly.Instance(own.module, threads.imports);
  const run = exports as Record<string, (() => void) | undefined>;
  const read = exports as Record<string, Reader | undefined>;
  const text = (unitAt: Reader, length: number): string => {
    let units = "";
    for (let index = 0; index < length; index++) units += String.fromCharCode(unitAt(index));
    return units;
  };
  /** A thrown string, or `Name: message`. */
  const errorText = (error: unknown): string => {
    const { __exn_render_kind: kind, __exn_render_char: unitAt } = read;
    const tag = exports.__exn_tag as WebAssembly.Tag | undefined;
    if (!kind || !unitAt || !tag || !(error instanceof WebAssembly.Exception) || !error.is(tag)) return String(error);
    const thrown = error.getArg(tag, 0);
    const slot = (number: number): string | undefined => {
      const length = kind(thrown, number);
      return length < 0 ? undefined : text(unitAt, length);
    };
    const message = slot(2);
    return slot(3) ?? `${slot(0) ?? slot(1) ?? "Error"}${message ? `: ${message}` : ""}`;
  };
  let error: string | undefined;
  try {
    run.__module_init?.();
    run.__drain_microtasks?.();
  } catch (thrown) {
    error = errorText(thrown);
  }
  const { __stdout_prepare: prepare, __stdout_char: unitAt } = read;
  if (prepare && unitAt) writeSync(1, text(unitAt, prepare()));
  threads.end(error === undefined ? 0 : 1, error);
}

/** The code of a thread. `__name` is what some bundlers call to keep the names of functions. */
const CODE = `const __name = (value) => value;
const own = require("node:worker_threads").workerData;
const threads = (${hostThreads})(own, require);
if (WebAssembly.Module.exports(own.module).some(({ name }) => name === "_start")) {
  let ended = { exitCode: 1, error: "" };
  try {
    ended = (${runWasiCommand})(own, threads.imports, require);
  } catch (error) {
    ended.error = String(error);
  }
  threads.end(ended.exitCode, ended.error);
} else (${runThread})(own, threads, require("node:fs").writeSync);`;

/**
 * Runs a WASI command, which may start others on threads of their own, and answers its exit code. This thread waits for
 * it. An exception that ends the command is on the error stream.
 */
export function runCommand(binary: Uint8Array, command: CommandSurroundings = {}): number {
  const module = new WebAssembly.Module(binary as BufferSource);
  const threads = threadsOf(module, command);
  let exitCode = 1;
  try {
    const toRun = { module, command, errorStream: THREAD_ERROR_STREAM } as const;
    ({ exitCode } = runWasiCommand(toRun, threads?.imports ?? {}, nodeLoader()));
  } finally {
    threads?.end(exitCode);
  }
  return exitCode;
}

/** Loads a module of Node. */
type Load = (name: string) => unknown;

function nodeLoader(): Load {
  const load = getSyncNodeLoader();
  if (!load) throw new Error("this host starts no programs on other threads: run the program in Node");
  return load;
}

/** The host for the program of `module`, or nothing where the program starts no others. */
export function threadsOf(module: WebAssembly.Module, command: CommandSurroundings = {}): HostedThreads | undefined {
  const [bytes] = WebAssembly.Module.customSections(module, SHARED_BYTES_SECTION);
  if (!bytes) return undefined;
  const first: Thread = {
    names: NAMES,
    module,
    bytesModule: new WebAssembly.Module(bytes),
    memory: new WebAssembly.Memory({ initial: 1, maximum: SHARED_BYTES_PAGES, shared: true }),
    count: new Int32Array(new SharedArrayBuffer(4)),
    record: 0,
    number: 0,
    command,
    errorStream: THREAD_ERROR_STREAM,
    code: CODE,
  };
  return hostThreads(first, nodeLoader());
}
