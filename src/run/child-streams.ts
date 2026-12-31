// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10741) The streams between a WASI command and the processes that it started, as descriptors of the command: it reads,
 * writes, ends, closes and awaits them by the same calls as its other descriptors. A thread has the other ends
 * (`child-broker.ts`).
 */
import type { BrokerNews, BrokerRequest, StartedProcess } from "./child-broker.js";
import type { pollWithStreams } from "./child-poll.js";

export type SystemCall = (...operands: number[]) => number;
export type SystemCalls = Record<string, SystemCall>;

export interface ChildStreams {
  /** Starts a process: how that went, and the number of its first stream. */
  start(process: Omit<StartedProcess, "first">): {
    readonly pid?: number;
    readonly error?: number;
    readonly first: number;
  };
  /** Answers 0 or the number of an error. */
  kill(pid: number, signal: number): number;
  /** Takes a stream that this process got from the one that started it, under the number it has. */
  adopt(descriptor: number): void;
  /** Puts the calls on these streams before those of the host. */
  extend(calls: SystemCalls, memory: () => WebAssembly.Memory): void;
  /** The command has ended: its children end too, and what it wrote to its parent is on its way. */
  end(): void;
}

/** `code` is that of the thread. The text of this function is also code of a child, so it uses nothing from outside. */
export function childStreams(
  code: string,
  load: (name: string) => unknown,
  makePoll: typeof pollWithStreams,
): ChildStreams {
  const threads = load("node:worker_threads") as typeof import("node:worker_threads");
  const ERROR = { again: 6, fault: 21, brokenPipe: 64, connectionReset: 15 };
  /** By the names of the system, as the broker answers them. */
  const REFUSED = { noPermission: -13, noAnswer: -110 };
  const FIRST = 0x4000_0000;
  const MOST_UNWRITTEN = 1024 * 1024;
  /** How long the thread may take to answer, in milliseconds. */
  const LONGEST_ANSWER = 30_000;

  interface Stream {
    readonly unread: Uint8Array[];
    unwritten: number;
    /** What a read ends with, once `unread` is empty. */
    outcome?: "end" | "error";
    isUnwritable: boolean;
    /** The command has closed it, but it may still write. */
    isClosed: boolean;
  }
  const streams = new Map<number, Stream>();
  const add = (at: number): void =>
    void streams.set(at, { unread: [], unwritten: 0, isUnwritable: false, isClosed: false });
  const opened = (at: number): Stream | undefined => {
    const stream = streams.get(at);
    return stream?.isClosed ? undefined : stream;
  };
  let next = FIRST;
  let memory: () => WebAssembly.Memory;

  const news = new Int32Array(new SharedArrayBuffer(4));
  const { port1: port, port2 } = new threads.MessageChannel();
  let thread: InstanceType<typeof threads.Worker> | undefined;
  let hasChildren = false;
  const ask = (request: BrokerRequest): void => {
    if (thread === undefined) {
      const workerData = { port: port2, news };
      thread = new threads.Worker(code, { eval: true, execArgv: [], workerData, transferList: [port2] });
      thread.unref();
      port.unref();
    }
    port.postMessage(request);
  };

  /** What the thread answered last to a start, a `kill` or a `stop`. */
  let answer: { readonly pid?: number; readonly error?: number } | undefined;
  const fail = (stream: Stream): void => {
    stream.outcome ??= "error";
    stream.isUnwritable = true;
  };
  const note = (one: BrokerNews): void => {
    if ("isBroken" in one) {
      answer ??= { error: REFUSED.noAnswer };
      streams.forEach(fail);
      return;
    }
    if (!("at" in one)) {
      answer = one;
      return;
    }
    const stream = streams.get(one.at);
    if (stream === undefined) return;
    if ("bytes" in one) {
      if (!stream.isClosed) stream.unread.push(one.bytes);
    } else if ("written" in one) stream.unwritten -= one.written;
    else if (one.outcome === "end") stream.outcome ??= "end";
    else if (one.outcome === "unwritable") stream.isUnwritable = true;
    else fail(stream);
    if (stream.isClosed && isWritten(stream)) streams.delete(one.at);
  };
  const isWritten = ({ unwritten, isUnwritable }: Stream): boolean => unwritten === 0 || isUnwritable;
  /** Takes what came; `isEnough` says whether to wait for more, at most until `end`. */
  const hear = (isEnough: () => boolean, end = Infinity): void => {
    for (;;) {
      const seen = Atomics.load(news, 0);
      for (let one = threads.receiveMessageOnPort(port); one; one = threads.receiveMessageOnPort(port))
        note(one.message);
      const rest = end - performance.now();
      if (isEnough() || rest <= 0) return;
      Atomics.wait(news, 0, seen, rest);
    }
  };
  const answerTo = (request: BrokerRequest) => {
    answer = undefined;
    ask(request);
    hear(() => answer !== undefined, performance.now() + LONGEST_ANSWER);
    return answer ?? { error: REFUSED.noAnswer };
  };

  /** The parts of the memory that `count` vectors name; undefined where one is not in it, or `size` is not. */
  const partsOf = (vectors: number, count: number, size: number): Uint8Array[] | undefined => {
    const { buffer } = memory();
    if (vectors + 8 * count > buffer.byteLength || size + 4 > buffer.byteLength) return undefined;
    const words = new DataView(buffer, vectors, 8 * count);
    const parts: Uint8Array[] = [];
    for (let at = 0; at < words.byteLength; at += 8) {
      const [from, length] = [words.getUint32(at, true), words.getUint32(at + 4, true)];
      if (from + length > buffer.byteLength) return undefined;
      parts.push(new Uint8Array(buffer, from, length));
    }
    return parts;
  };
  const answerSize = (size: number, moved: number): number => {
    new DataView(memory().buffer).setUint32(size, moved, true);
    return 0;
  };
  const read = (at: number, { unread, outcome }: Stream, parts: readonly Uint8Array[], size: number): number => {
    if (unread.length === 0 && outcome === undefined) return ERROR.again;
    if (unread.length === 0 && outcome === "error") return ERROR.connectionReset;
    let taken = 0;
    for (const part of parts)
      for (let filled = 0; filled < part.length && unread.length > 0; ) {
        const [first] = unread as [Uint8Array];
        const bytes = first.subarray(0, part.length - filled);
        part.set(bytes, filled);
        filled += bytes.length;
        taken += bytes.length;
        if (bytes.length === first.length) unread.shift();
        else unread[0] = first.subarray(bytes.length);
      }
    if (taken > 0) ask({ at, taken });
    return answerSize(size, taken);
  };
  const write = (at: number, stream: Stream, parts: readonly Uint8Array[], size: number): number => {
    if (stream.isUnwritable) return ERROR.brokenPipe;
    const room = MOST_UNWRITTEN - stream.unwritten;
    if (room <= 0) return ERROR.again;
    let written = 0;
    for (const part of parts) {
      const bytes = part.slice(0, room - written);
      if (bytes.length === 0) continue;
      ask({ at, write: bytes });
      written += bytes.length;
    }
    stream.unwritten += written;
    return answerSize(size, written);
  };
  /** The call that moves bytes, where `move` does it for these streams. */
  const moving =
    (host: SystemCall, move: typeof read): SystemCall =>
    (at, vectors, count, size, ...more) => {
      const stream = opened(at!);
      if (stream === undefined) return host(at!, vectors!, count!, size!, ...more);
      hear(() => true);
      const parts = partsOf(vectors! >>> 0, count! >>> 0, size! >>> 0);
      return parts === undefined ? ERROR.fault : move(at!, stream, parts, size! >>> 0);
    };
  const leaving =
    (host: SystemCall, leave: "end" | "close"): SystemCall =>
    (at, ...operands) => {
      const stream = opened(at!);
      if (stream === undefined) return host(at!, ...operands);
      if (leave === "close") {
        stream.isClosed = true;
        stream.unread.length = 0;
        if (isWritten(stream)) streams.delete(at!);
      }
      ask({ at: at!, leave });
      return 0;
    };

  return {
    start(process) {
      const first = next;
      const { permission } = load("node:process") as { permission?: { has(scope: string): boolean } };
      // A thread does not have the restrictions of its process.
      if (permission && !permission.has("child")) return { error: REFUSED.noPermission, first };
      hasChildren = true;
      next += process.streams.length + 1;
      for (let at = first; at < next; at++) add(at);
      const started = answerTo({ start: { ...process, first } });
      if (started.error) for (let at = first; at < next; at++) streams.delete(at);
      return { ...started, first };
    },
    kill: (pid, signal) => answerTo({ kill: pid, signal }).error ?? 0,
    adopt(descriptor) {
      add(descriptor);
      ask({ adopt: descriptor, at: descriptor });
    },
    extend(calls, itsMemory) {
      memory = itsMemory;
      calls.fd_read = moving(calls.fd_read!, read);
      calls.fd_write = moving(calls.fd_write!, write);
      calls.sock_shutdown = leaving(calls.sock_shutdown!, "end");
      calls.fd_close = leaving(calls.fd_close!, "close");
      const isReady = (at: number, isRead: boolean): boolean | undefined => {
        const stream = opened(at);
        if (stream === undefined) return undefined;
        const { unread, outcome, unwritten, isUnwritable } = stream;
        return isRead ? unread.length > 0 || outcome !== undefined : isUnwritable || unwritten < MOST_UNWRITTEN;
      };
      calls.poll_oneoff = makePoll({ isReady, hear }, memory, calls.poll_oneoff!);
    },
    end() {
      if (thread === undefined) return;
      if (hasChildren) answerTo({ stop: true });
      else hear(() => [...streams.values()].every(isWritten));
      void thread.terminate();
      thread = undefined;
    },
  };
}
