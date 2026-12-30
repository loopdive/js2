// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10123) The host of a program that starts others (`src/shared/contracts/thread-host.ts`), in Node. Each runs in a worker
 * thread, whose code is the text of functions (`CODE` below), which may use nothing from outside. Every thread is a host for those that it starts, because the one that started it may be asleep.
 */
import { getSyncNodeLoader } from "../env.js";
import { childPackets } from "./command-mailbox.js";
import { type CommandPort, commandPort, endpoint } from "./command-port.js";
import { SHARED_BYTES_IMPORT, SHARED_BYTES_PAGES } from "../shared/contracts/shared-bytes.js";
import { EMBEDDER_CLOCK, EMBEDDER_MONOTONIC_CLOCK } from "../shared/contracts/host-time.js";
import { EMBEDDER_RANDOM } from "../shared/contracts/host-random.js";
import {
  SHARED_BYTES_SECTION,
  MOST_THREADS,
  THREAD_ERROR_STREAM,
  THREAD_HOST_FUNCTION,
  THREAD_HOST_IMPORT,
  THREAD_PLACES,
  THREAD_PROGRAM_SECTION,
  THREAD_QUESTION,
} from "../shared/contracts/thread-host.js";
import { type CommandSurroundings, type CommandToRun, type EndedCommand, runWasiCommand } from "./wasi-command.js";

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
  /** How many threads were started so far; then for each that runs its record and that of the one that started it. */
  readonly family: Int32Array;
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
  end(ended: EndedCommand): void;
}

function hostThreads(own: Thread, load: Load): HostedThreads {
  const { Worker } = load("node:worker_threads") as typeof import("node:worker_threads");
  const { names, memory, family } = own;
  const { question, at } = names;
  const bytes = new WebAssembly.Instance(own.bytesModule, { [names.bytes]: { memory } })
    .exports as unknown as SharedBytes;
  if (own.record) bytes.begin(own.record);
  const programs = WebAssembly.Module.customSections(own.module, names.programs);
  const modules: WebAssembly.Module[] = [];
  /** Those that this thread started, by their record, until the program gives that back. */
  const workers = new Map<number, InstanceType<typeof Worker>>();
  const word = (address: number) => new Int32Array(memory.buffer, address, 1);

  /** The row of a new thread, or 0 where there are too many. */
  const enter = (record: number): number => {
    for (let row = 1; row < family.length; row += 2)
      if (Atomics.compareExchange(family, row, 0, record) === 0) {
        Atomics.store(family, row + 1, own.record);
        return row;
      }
    return 0;
  };
  const leave = (row: number): void => {
    // Nobody has this number, so that who takes the row next is not taken for a child of the former one's parent.
    Atomics.store(family, row + 1, -1);
    Atomics.store(family, row, 0);
  };
  const rowOf = (record: number): number => {
    for (let row = 1; row < family.length; row += 2) if (Atomics.load(family, row) === record) return row;
    return 0;
  };
  /** Stops all threads that the one with this record started, and those that they started. */
  const stopStartedBy = (record: number): void => {
    for (let row = 1; row < family.length; row += 2) {
      const child = Atomics.load(family, row);
      if (child === 0 || Atomics.load(family, row + 1) !== record) continue;
      bytes.stop(child);
      leave(row);
      stopStartedBy(child);
    }
  };

  const noteEnd = (record: number, { exitCode, error }: EndedCommand): void => {
    bytes.stop(record);
    // From here on it is the host that calls them, which nobody stops.
    if (record === own.record) bytes.begin(0);
    if (Atomics.load(word(record + at.ended), 0) === 0) {
      // A text is as long as its block, so that the block can be used again.
      const size = error === undefined ? 0 : 2 ** Math.ceil(Math.log2(2 * error.length + 8)) - 8;
      const block = error === undefined ? 0 : bytes.allocate(size, size);
      if (block) {
        const units = new Uint16Array(memory.buffer, block, error!.length);
        for (let index = 0; index < units.length; index++) units[index] = error!.charCodeAt(index);
        Atomics.store(word(record + at.error), 0, block);
      }
      Atomics.compareExchange(word(record + at.ended), 0, 0, exitCode + 1);
    }
    // Who is about to wait for a message sees that there is something else. It may have ended before it could say so.
    Atomics.compareExchange(word(record + at.fromThread), 0, 0, 1);
    bytes.notify(record + at.fromThread, 1);
  };
  /** The last that a host does with the record. */
  const leaveRecord = (record: number): void => void Atomics.store(word(record + at.left), 0, 1);

  const start = (record: number, program: number, command = own.command): number => {
    if (!enter(record)) return 0;
    const module = (modules[program] ??= new WebAssembly.Module(programs[program]!));
    const number = Atomics.add(family, 0, 1) + 1;
    const workerData: Thread = { ...own, module, record, number, command };
    // The options of this process may name another kind of code (`--input-type=module`), or code to load first.
    const worker = new Worker(own.code, { eval: true, execArgv: [], workerData });
    workers.set(record, worker);
    // It says itself how it ended, unless it was ended. As long as this thread runs without a pause it hears neither.
    const gone = (ended: EndedCommand): void => {
      if (workers.get(record) !== worker) return;
      forget(record);
      noteEnd(record, ended);
      leaveRecord(record);
    };
    worker.on("exit", (exitCode) => gone({ exitCode }));
    worker.on("error", (error) => gone({ exitCode: 1, error: String(error) }));
    return number;
  };

  const forget = (record: number): void => {
    if (!workers.delete(record)) return;
    const row = rowOf(record);
    if (row) leave(row);
  };

  const terminate = (record: number, exitCode: number): void => {
    const worker = workers.get(record);
    if (!worker) return;
    stopStartedBy(record);
    // It may still run for a while, so its record is not left yet.
    void worker.terminate();
    noteEnd(record, { exitCode });
  };

  /** Only the arguments travel from the guest. The host supplies code and preopens. */
  const startFile = (record: number, address: number): number => {
    const length = word(address)[0]!;
    if (length <= 0 || length > 2 ** 22) return 0;
    const { program, filename, cwd, argv, execArgv, env } = JSON.parse(
      Buffer.from(memory.buffer, address + 4, length * 2).toString("utf16le"),
    );
    if (
      !Number.isInteger(program) ||
      !programs[program] ||
      typeof filename !== "string" ||
      !filename.startsWith("/") ||
      !Array.isArray(argv)
    )
      return 0;
    const parent = own.command.env;
    const variables: Record<string, string> = Object.create(null);
    for (const [key, value] of Object.entries(env ?? parent ?? {}))
      if (!key.startsWith("JS2_WASI_")) variables[key] = String(value);
    variables.JS2_WASI_EXEC_PATH = own.command.selfSpawn ?? parent?.JS2_WASI_EXEC_PATH ?? "/usr/bin/node";
    variables.JS2_WASI_CWD = cwd;
    variables.JS2_WASI_EXEC_ARGV =
      execArgv === undefined ? (parent?.JS2_WASI_EXEC_ARGV ?? "[]") : JSON.stringify(execArgv);
    return start(record, program, {
      args: [filename, ...argv.map(String)],
      env: variables,
      preopens: own.command.preopens,
      totalMemory: own.command.totalMemory,
    });
  };

  const ask = (asked: number, thread: number, value: number): number => {
    if (asked === question.self) return own.record;
    if (asked === question.number) return own.number;
    if (asked === question.start) return start(thread, value);
    if (asked === question.startFile) return startFile(thread, value);
    if (asked === question.end) terminate(thread, value);
    if (asked === question.release) {
      forget(thread);
      bytes.release(thread);
    }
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
    end(ended) {
      for (const record of workers.keys()) terminate(record, 1);
      if (!own.record) return;
      noteEnd(own.record, ended);
      leaveRecord(own.record);
    },
  };
}

/**
 * The code of a thread. `__name` is what some bundlers call to keep the names of functions. Node warns of its WASI in each
 * thread anew.
 */
const CODE = `const __name = (value) => value;
process.emitWarning = () => {};
const own = require("node:worker_threads").workerData;
const threads = (${hostThreads})(own, require);
let ended;
try {
  ended = (${runWasiCommand})(own, threads.imports, require);
} catch (error) {
  ended = { exitCode: 1, error: String(error) };
}
threads.end(ended);`;

/**
 * Runs a WASI command, which may start others on threads of their own, and answers its exit code. This thread waits for
 * it. An exception that ends the command is on the error stream.
 */
export function runCommand(binary: Uint8Array, command: CommandSurroundings = {}): number {
  const load = nodeLoader();
  // Keep the child image independent of later writes to a caller's buffer.
  const image = command.selfSpawn === undefined ? binary : new Uint8Array(binary);
  const module = new WebAssembly.Module(image as BufferSource);
  const port = command.selfSpawn === undefined ? undefined : commandPort(image, command, childBootstrap(), load);
  const root = { module, command, errorStream: THREAD_ERROR_STREAM } as const;
  return runRoot(root, threadsOf(module, command), load, runWasiCommand, port);
}

/** Both launchers must stop the entire family when the root returns or traps. */
function runRoot(
  root: CommandToRun,
  threads: HostedThreads | undefined,
  load: Load,
  run: typeof runWasiCommand,
  port?: CommandPort,
): number {
  let ended: EndedCommand = { exitCode: 1 };
  try {
    ended = run(root, threads?.imports ?? {}, load, port);
  } finally {
    port?.close?.();
    threads?.end(ended);
  }
  return ended.exitCode;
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
  const first = firstThread(module, command, CONFIG, CODE);
  return first && hostThreads(first, nodeLoader());
}

const CONFIG = {
  names: NAMES,
  section: SHARED_BYTES_SECTION,
  pages: SHARED_BYTES_PAGES,
  limit: MOST_THREADS,
  errorStream: THREAD_ERROR_STREAM,
} as const;

/** Also used in a fresh process, with its own family and shared memory. */
function firstThread(
  module: WebAssembly.Module,
  command: CommandSurroundings,
  config: typeof CONFIG,
  code: string,
): Thread | undefined {
  const [bytes] = WebAssembly.Module.customSections(module, config.section);
  if (!bytes) return undefined;
  return {
    names: config.names,
    module,
    bytesModule: new WebAssembly.Module(bytes),
    memory: new WebAssembly.Memory({ initial: 1, maximum: config.pages, shared: true }),
    family: new Int32Array(new SharedArrayBuffer(4 * (1 + 2 * config.limit))),
    record: 0,
    number: 0,
    // Only the root's command port can start children. Keep their images out of workerData.
    command:
      command.childPrograms || command.childEvaluations || command.childScripts
        ? { ...command, childPrograms: undefined, childEvaluations: undefined, childScripts: undefined }
        : command,
    errorStream: config.errorStream,
    code,
  };
}

/** Fixed launcher source. The command header and Wasm travel as data on stdin or a separate pipe. */
function childBootstrap(): string {
  return `const __name = value => value;
const family = process.argv[1] === "family";
const input = require("node:fs").readFileSync(family || process.argv[1] === "upload" ? 3 : 0);
const split = input.indexOf(10);
const command = JSON.parse(input.subarray(0, split).toString());
const program = new WebAssembly.Module(input.subarray(split + 1));
const config = ${JSON.stringify(CONFIG)};
const own = (${firstThread})(program, command, config, ${JSON.stringify(CODE)});
const threads = own && (${hostThreads})(own, require);
const root = { module: program, command, errorStream: config.errorStream };
const port = family ? (${endpoint})((${childPackets})(require), 2147483646, "child") : undefined;
process.exitCode = (${runRoot})(root, threads, require, ${runWasiCommand}, port);`;
}
