// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10741) The streams between a WASI command and the processes that it started, as descriptors of the command: it reads,
 * writes, ends, closes and awaits them by the same calls as its other descriptors. A thread has the other ends
 * (`child-broker.ts`).
 */
import type { BrokerNews, BrokerRequest, StartedProcess } from "./child-broker.js";

type Call = (...operands: number[]) => number;
export type SystemCalls = Record<string, Call>;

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
  /** Waits until everything that was written is on its way: the thread ends with this process. */
  settle(): void;
}

/** `code` is that of the thread. The text of this function is also code of a child, so it uses nothing from outside. */
export function childStreams(code: string, load: (name: string) => unknown): ChildStreams {
  const { MessageChannel, Worker, receiveMessageOnPort } = load(
    "node:worker_threads",
  ) as typeof import("node:worker_threads");
  const ERROR = { again: 6, badDescriptor: 8, brokenPipe: 64, connectionReset: 15 };
  const EVENT = { clock: 0, read: 1 };
  const [SUBSCRIPTION_SIZE, EVENT_SIZE] = [48, 32];
  const FIRST = 0x4000_0000;
  const MOST_UNWRITTEN = 1024 * 1024;
  /** How long one call waits where there are streams of the host too, in milliseconds. */
  const PART = 10;

  interface Stream {
    readonly unread: Uint8Array[];
    unwritten: number;
    outcome?: "end" | "error";
  }
  const streams = new Map<number, Stream>();
  /** Those that the command has closed, which may still write. */
  const closing = new Map<number, Stream>();
  const add = (at: number): void => void streams.set(at, { unread: [], unwritten: 0 });
  let next = FIRST;
  let memory: () => WebAssembly.Memory;

  const news = new Int32Array(new SharedArrayBuffer(4));
  const { port1: port, port2 } = new MessageChannel();
  let hasThread = false;
  const ask = (request: BrokerRequest): void => {
    if (!hasThread) {
      hasThread = true;
      const workerData = { port: port2, news };
      new Worker(code, { eval: true, execArgv: [], workerData, transferList: [port2] }).unref();
      port.unref();
    }
    port.postMessage(request);
  };

  /** What the thread answered last to a start or a `kill`. */
  let answer: { readonly pid?: number; readonly error?: number } | undefined;
  const note = (one: BrokerNews): void => {
    if (!("at" in one)) {
      answer = one;
      return;
    }
    const stream = streams.get(one.at) ?? closing.get(one.at);
    if (stream === undefined) return;
    if ("bytes" in one) stream.unread.push(one.bytes);
    else if ("written" in one) stream.unwritten -= one.written;
    else stream.outcome = one.outcome;
  };
  /** Takes what came; `isEnough` says whether to wait for more, at most until `end`. */
  const hear = (isEnough: () => boolean, end = Infinity): void => {
    for (;;) {
      const seen = Atomics.load(news, 0);
      for (let one = receiveMessageOnPort(port); one; one = receiveMessageOnPort(port)) note(one.message);
      const rest = end - performance.now();
      if (isEnough() || rest <= 0) return;
      Atomics.wait(news, 0, seen, rest);
    }
  };
  const answerTo = (request: BrokerRequest) => {
    answer = undefined;
    ask(request);
    hear(() => answer !== undefined);
    return answer!;
  };

  const view = () => new DataView(memory().buffer);
  /** The parts of the memory that `count` vectors name. */
  const partsOf = (vectors: number, count: number): Uint8Array[] =>
    Array.from({ length: count }, (_, index) => {
      const [at, size] = [0, 4].map((offset) => view().getUint32(vectors + 8 * index + offset, true));
      return new Uint8Array(memory().buffer, at, size);
    });

  const read = (at: number, stream: Stream, vectors: number, count: number, size: number): number => {
    hear(() => true);
    const { unread, outcome } = stream;
    if (unread.length === 0 && outcome === undefined) return ERROR.again;
    if (unread.length === 0 && outcome === "error") return ERROR.connectionReset;
    let taken = 0;
    for (const part of partsOf(vectors, count))
      for (let filled = 0; filled < part.length && unread.length > 0; ) {
        const [first] = unread as [Uint8Array];
        const bytes = first.subarray(0, part.length - filled);
        part.set(bytes, filled);
        filled += bytes.length;
        taken += bytes.length;
        if (bytes.length === first.length) unread.shift();
        else unread[0] = first.subarray(bytes.length);
      }
    view().setUint32(size, taken, true);
    if (taken > 0) ask({ at, taken });
    return 0;
  };
  const write = (at: number, stream: Stream, vectors: number, count: number, size: number): number => {
    hear(() => true);
    if (stream.outcome === "error") return ERROR.brokenPipe;
    if (stream.unwritten >= MOST_UNWRITTEN) return ERROR.again;
    let written = 0;
    for (const part of partsOf(vectors, count)) {
      ask({ at, write: part.slice() });
      written += part.length;
    }
    stream.unwritten += written;
    view().setUint32(size, written, true);
    return 0;
  };
  const close = (at: number, stream: Stream): number => {
    streams.delete(at);
    if (stream.unwritten > 0) closing.set(at, stream);
    ask({ at, leave: "close" });
    return 0;
  };
  const finish = (at: number): number => {
    ask({ at, leave: "end" });
    return 0;
  };

  const isReady = ({ unread, outcome, unwritten }: Stream, kind: number): boolean =>
    outcome !== undefined || (kind === EVENT.read ? unread.length > 0 : unwritten < MOST_UNWRITTEN);
  /** How many of `others` the host has something for now; their events are at `events`. */
  const pollHost = (host: Call, area: Uint8Array, others: readonly Uint8Array[], events: number, size: number) => {
    const { byteOffset: subscriptions } = area;
    const kept = area.slice();
    // There is room for the clock, as at least one stream of a child is in the area.
    const now = new Uint8Array(SUBSCRIPTION_SIZE);
    now.fill(255, 0, 8);
    now[16] = 1;
    [now, ...others].forEach((bytes, index) => area.set(bytes, index * SUBSCRIPTION_SIZE));
    const error = host(subscriptions, events, others.length + 1, size);
    area.set(kept);
    if (error !== 0) return 0;
    let found = 0;
    for (let index = 0; index < view().getUint32(size, true); index++) {
      const from = events + index * EVENT_SIZE;
      if (view().getUint8(from + 10) === EVENT.clock) continue;
      new Uint8Array(memory().buffer).copyWithin(events + found++ * EVENT_SIZE, from, from + EVENT_SIZE);
    }
    return found;
  };
  /** Waits for streams of children and of the host at once. */
  const poll = (host: Call, subscriptions: number, events: number, count: number, size: number): number => {
    const all = Array.from({ length: count }, (_, index) => {
      const at = subscriptions + index * SUBSCRIPTION_SIZE;
      const [kind, descriptor] = [view().getUint8(at + 8), view().getUint32(at + 16, true)];
      return { at, kind, descriptor, stream: kind === EVENT.clock ? undefined : streams.get(descriptor) };
    });
    const own = all.filter(({ stream }) => stream !== undefined);
    if (own.length === 0) return host(subscriptions, events, count, size);
    const clocks = all.filter(({ kind }) => kind === EVENT.clock);
    const area = new Uint8Array(memory().buffer, subscriptions, count * SUBSCRIPTION_SIZE);
    const others = all
      .filter((one) => !own.includes(one) && !clocks.includes(one))
      .map(({ at }) => area.slice(at - subscriptions, at - subscriptions + SUBSCRIPTION_SIZE));
    const start = performance.now();
    const wait = Math.min(...clocks.map(({ at }) => Number(view().getBigUint64(at + 24, true)) / 1e6));
    const ready = () => own.filter(({ stream, kind }) => isReady(stream!, kind));
    const end = start + wait;
    let found = 0;
    for (;;) {
      if (others.length > 0) found = pollHost(host, area, others, events, size);
      hear(() => found > 0 || ready().length > 0, others.length > 0 ? Math.min(end, performance.now() + PART) : end);
      if (found > 0 || ready().length > 0 || performance.now() >= end) break;
    }
    const due = performance.now() >= end ? clocks : [];
    for (const { at, kind } of [...ready(), ...due].slice(0, count - found)) {
      const event = events + found++ * EVENT_SIZE;
      new Uint8Array(memory().buffer, event, EVENT_SIZE).fill(0);
      view().setBigUint64(event, view().getBigUint64(at, true), true);
      view().setUint8(event + 10, kind);
    }
    view().setUint32(size, found, true);
    return 0;
  };
  const isWritten = ({ unwritten, outcome }: Stream): boolean => unwritten === 0 || outcome === "error";

  return {
    settle: () => hear(() => [...streams.values(), ...closing.values()].every(isWritten)),
    start(process) {
      const first = next;
      for (let index = 0; index <= process.streams.length; index++) add(next++);
      return { ...answerTo({ start: { ...process, first } }), first };
    },
    kill: (pid, signal) => answerTo({ kill: pid, signal }).error ?? 0,
    adopt(descriptor) {
      add(descriptor);
      ask({ adopt: descriptor, at: descriptor });
    },
    extend(calls, itsMemory) {
      memory = itsMemory;
      const own = {
        fd_read: read,
        fd_write: write,
        fd_close: close,
        sock_shutdown: finish,
      } as Record<string, (at: number, stream: Stream, ...operands: number[]) => number>;
      for (const [name, call] of Object.entries(own)) {
        const host = calls[name]!;
        calls[name] = (at, ...operands) => {
          const stream = streams.get(at!);
          return stream ? call(at!, stream, ...operands) : host(at!, ...operands);
        };
      }
      const host = calls.poll_oneoff!;
      calls.poll_oneoff = (...operands) => poll(host, ...(operands as [number, number, number, number]));
    },
  };
}
