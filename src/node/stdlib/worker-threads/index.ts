// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10123) `node:worker_threads`: `Worker` for the programs that were compiled along, and the thread's own side. */
import { errorOf } from "../../../stdlib/web/cloneable.js";
import { globalValue } from "../../../stdlib/web/values.js";
import { ask, Inbox, newBlock, send, startFile, WORD } from "./channel.js";
import { Emitter } from "./emitter.js";

declare const __js2wasm_shared_buffer_name: (buffer: SharedArrayBuffer) => number;
declare const __js2wasm_shared_buffer_named: (name: number) => SharedArrayBuffer;
declare const WORKER_FILES: Readonly<Record<string, string>>;
/** The keys of the programs that this one can start, by their number. The compiler writes them in front of this library. */
declare const WORKER_PROGRAMS: readonly string[];
/** The texts of those that did not compile, with the reason. */
declare const WORKER_FAILURES: readonly (readonly [text: string, reason: string])[];

interface WorkerOptions {
  readonly eval?: boolean;
  readonly argv?: readonly string[];
  readonly execArgv?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly workerData?: unknown;
  readonly transferList?: Iterable<unknown>;
}

function workerLaunch(text: string, options: WorkerOptions) {
  if (options.eval) return { program: programNumber("eval:" + text), launch: undefined };
  const proc = (globalThis as { process?: { cwd(): string; env: Record<string, string>; execArgv?: string[] } })
    .process;
  const cwd = proc?.cwd() ?? "/";
  const filename = WORKER_FILES[text.startsWith("/") ? text : cwd + "\0" + text];
  if (!filename) throw new Error("No Worker linked for " + text + " in " + cwd);
  const program = programNumber("file:" + filename);
  const launch = JSON.stringify({
    program,
    filename,
    cwd,
    argv: options.argv ?? [],
    execArgv: options.execArgv ?? proc?.execArgv,
    env: options.env ?? proc?.env,
  });
  return { program, launch };
}

function programNumber(text: string): number {
  const program = WORKER_PROGRAMS.indexOf(text);
  if (program >= 0) return program;
  const failure = WORKER_FAILURES.find(([failed]) => failed === text);
  throw new Error(
    failure?.[1] ?? "js2 compiled no program for this Worker: its text has to be known when the program is compiled",
  );
}

/** The records of threads that have ended. A host may still be about to leave one. */
const ended: Int32Array[] = [];
function releaseRecords(): void {
  for (const record of ended.splice(0))
    if (Atomics.load(record, WORD.left)) ask.release(__js2wasm_shared_buffer_name(record.buffer as SharedArrayBuffer));
    else ended.push(record);
}

class Worker extends Emitter {
  readonly #name: number;
  #record: Int32Array | undefined;
  readonly #inbox: Inbox;
  readonly #ended: Promise<number>;
  #end!: (exitCode: number) => void;
  threadId: number;

  constructor(source: unknown, options: WorkerOptions = {}) {
    super();
    const { program, launch } = workerLaunch(String(source), options);
    releaseRecords();
    const block = newBlock(4 * WORD.count);
    const record = new Int32Array(block, 0, WORD.count);
    this.#record = record;
    this.#name = __js2wasm_shared_buffer_name(block);
    this.#ended = new Promise((resolve) => (this.#end = resolve));
    // Its first message, which is there before it runs.
    send(record, WORD.toThread, options.workerData, options.transferList);
    this.threadId = launch === undefined ? ask.start(this.#name, program) : startFile(this.#name, launch);
    if (this.threadId === 0) {
      ask.release(this.#name);
      throw new Error("The host of this program starts no thread");
    }
    this.#inbox = new Inbox(record, WORD.fromThread);
    this.#inbox.deliver = (value) => this.emit("message", value);
    this.#inbox.emptied = () => this.#lookForEnd(record);
    this.#inbox.open();
  }

  #lookForEnd(record: Int32Array): void {
    const end = Atomics.load(record, WORD.ended);
    if (end === 0 || this.#record === undefined) return;
    const error = Atomics.load(record, WORD.error);
    const exitCode = end - 1;
    this.#inbox.close();
    ended.push(record);
    this.#record = undefined;
    this.threadId = -1;
    this.#end(exitCode);
    try {
      if (error) this.emit("error", errorOfThread(error));
    } finally {
      this.emit("exit", exitCode);
    }
  }

  postMessage(value: unknown, transfer?: Iterable<unknown>): void {
    if (this.#record) send(this.#record, WORD.toThread, value, transfer);
  }

  /** The exit code, once the thread has ended. */
  terminate(): Promise<number> {
    if (this.#record) ask.end(this.#name, 1);
    return this.#ended;
  }

  ref(): this {
    this.#inbox.await(true);
    return this;
  }

  unref(): this {
    this.#inbox.await(false);
    return this;
  }
}

/** The error whose text `Name: message` the host left in the block `name`. */
function errorOfThread(name: number): Error {
  const units = new Uint16Array(__js2wasm_shared_buffer_named(name));
  let text = "";
  for (const unit of units) if (unit !== 0) text += String.fromCharCode(unit);
  ask.release(name);
  const end = text.indexOf(": ");
  const kind = end < 0 ? text : text.slice(0, end);
  return kind.endsWith("Error") ? errorOf(kind, end < 0 ? "" : text.slice(end + 2)) : new Error(text);
}

/** The way back to the thread that started this one. */
class MessagePort extends Emitter {
  readonly #record: Int32Array;
  readonly #inbox: Inbox;

  constructor(record: Int32Array, inbox: Inbox) {
    super();
    this.#record = record;
    this.#inbox = inbox;
    inbox.deliver = (value) => this.emit("message", value);
  }

  /** As in node, the port keeps its thread running as long as somebody listens. */
  protected override listenersChanged(event: string): void {
    if (event !== "message") return;
    if (this.listenerCount(event)) this.#inbox.open();
    else this.#inbox.close();
  }

  postMessage(value: unknown, transfer?: Iterable<unknown>): void {
    send(this.#record, WORD.fromThread, value, transfer);
  }

  start(): void {
    this.#inbox.open();
  }

  close(): void {
    this.#inbox.close();
  }

  ref(): this {
    this.#inbox.await(true);
    return this;
  }

  unref(): this {
    this.#inbox.await(false);
    return this;
  }
}

function ownThread(): object {
  const name = ask.self();
  if (name === 0) return { isMainThread: true, parentPort: null, workerData: null, threadId: 0 };
  const record = new Int32Array(__js2wasm_shared_buffer_named(name), 0, WORD.count);
  // The first message is what the thread was started with.
  const inbox = new Inbox(record, WORD.toThread);
  const [workerData] = inbox.poll()!;
  return { isMainThread: false, parentPort: new MessagePort(record, inbox), workerData, threadId: ask.number() };
}

Object.defineProperty(globalThis, "__js2wasm_worker_threads", globalValue({ Worker, MessagePort, ...ownThread() }));
