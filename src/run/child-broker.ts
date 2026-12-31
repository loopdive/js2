// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10741) Has the processes that a WASI command started, and their streams. It runs on a thread of its own, because the
 * command's thread waits for what comes without ever returning to its event loop.
 */
import type { Socket } from "node:net";
import type { MessagePort } from "node:worker_threads";

/** What each stream of a child is: one that the command has the other end of, none, or one of the three of this process. */
export type ChildStream = "pipe" | "ignore" | 0 | 1 | 2;

/** What the command's thread asks. `at` is the number by which it knows the stream. */
export type BrokerRequest =
  | { readonly start: StartedProcess }
  | { readonly kill: number; readonly signal: number }
  /** Ends all processes. */
  | { readonly stop: true }
  /** A stream that this process got from the one that started it. */
  | { readonly adopt: number; readonly at: number }
  | { readonly at: number; readonly write: Uint8Array }
  | { readonly at: number; readonly taken: number }
  | { readonly at: number; readonly leave: "end" | "close" };

export interface StartedProcess {
  readonly file: string;
  readonly args: readonly string[];
  readonly streams: readonly ChildStream[];
  /** The numbers of `streams`, and behind them that of the stream that says how the process ended. */
  readonly first: number;
  /** What the process reads first, from a stream behind `streams`. */
  readonly image: readonly Uint8Array[];
}

/** What it tells: how a start, a `kill` or a `stop` went, or what happened to a stream. */
export type BrokerNews =
  | { readonly pid?: number; readonly error?: number }
  | { readonly at: number; readonly bytes: Uint8Array }
  | { readonly at: number; readonly written: number }
  | { readonly at: number; readonly outcome: "end" | "unwritable" | "error" }
  /** Nothing follows. */
  | { readonly isBroken: true };

/** The text of this function is the code of the thread, so it uses nothing from outside. */
export function serveChildren(port: MessagePort, news: Int32Array, load: (name: string) => unknown): void {
  const { spawn } = load("node:child_process") as typeof import("node:child_process");
  const net = load("node:net") as typeof import("node:net");
  /** As much as the command may leave unread before the other side has to wait. */
  const MOST_UNREAD = 1024 * 1024;
  const MOST_PROCESSES = 64;
  /** Those of ended processes count until the command closes them. */
  const MOST_STREAMS = 256;
  const TOO_MANY = -11;
  const [NO_SUCH_PROCESS, INVALID] = [-3, -22];
  interface Served {
    readonly stream: Socket;
    unread: number;
    /** Whether the process at the other end has ended. */
    isLeft: boolean;
  }
  const streams = new Map<number, Served>();
  const processes = new Map<number, ReturnType<typeof spawn>>();

  const tell = (one: BrokerNews): void => {
    port.postMessage(one);
    Atomics.add(news, 0, 1);
    Atomics.notify(news, 0);
  };
  process.on("uncaughtException", () => tell({ isBroken: true }));
  const errorOf = (reason: unknown): number => (reason as NodeJS.ErrnoException).errno ?? INVALID;

  const serve = (at: number, stream: Socket): void => {
    const served = { stream, unread: 0, isLeft: false };
    streams.set(at, served);
    // When the other side sends nothing more, the command decides whether it does.
    stream.allowHalfOpen = true;
    stream.on("data", (bytes: Uint8Array) => {
      served.unread += bytes.length;
      if (served.unread >= MOST_UNREAD) stream.pause();
      tell({ at, bytes });
    });
    stream.on("end", () => tell({ at, outcome: "end" }));
    stream.on("error", () => tell({ at, outcome: "error" }));
  };
  const start = ({ file, args, streams: kinds, first, image }: StartedProcess): void => {
    if (processes.size >= MOST_PROCESSES || streams.size + kinds.length > MOST_STREAMS) {
      tell({ error: TOO_MANY });
      return;
    }
    const child = spawn(file, args, { env: {}, stdio: [...kinds, "pipe", "pipe"] });
    const { pid, stdio } = child;
    child.on("error", (reason) => {
      if (pid === undefined) tell({ error: errorOf(reason) });
    });
    if (pid === undefined) return;
    processes.set(pid, child);
    const [ending, piped] = [first + kinds.length, kinds.flatMap((kind, index) => (kind === "pipe" ? [index] : []))];
    const sockets = piped.map((index) => stdio[index] as Socket);
    piped.forEach((index, place) => serve(first + index, sockets[place]!));
    const [feed, lifeline] = stdio.slice(kinds.length) as [Socket, Socket];
    // It may end before it has read all.
    for (const stream of [feed, lifeline]) stream.on("error", () => {});
    for (const part of image) feed.write(part);
    feed.end();
    child.on("exit", (status, signal) => {
      processes.delete(pid);
      for (const index of piped) {
        const served = streams.get(first + index);
        if (served) served.isLeft = true;
      }
      // As the system tells who writes to it: with EPIPE.
      const leftInput = sockets.some(({ writableLength, errored }) => writableLength > 0 || errored != null);
      tell({ at: ending, bytes: new TextEncoder().encode(JSON.stringify({ status, signal, leftInput })) });
      tell({ at: ending, outcome: "end" });
    });
    tell({ pid });
  };
  const kill = (pid: number, signal: number): void =>
    tell({ error: processes.get(pid)?.kill(signal) ? 0 : NO_SUCH_PROCESS });
  /** Answers once none is left: this thread ends then, and nothing would collect them. */
  const stop = (): void => {
    if (processes.size === 0) tell({ error: 0 });
    for (const child of processes.values()) {
      child.on("exit", () => processes.size === 0 && tell({ error: 0 }));
      child.kill("SIGKILL");
    }
  };
  /** Answers the error with which `work` ends. */
  const attempt = (work: () => void): void => {
    try {
      work();
    } catch (reason) {
      tell({ error: errorOf(reason) });
    }
  };

  port.on("message", (request: BrokerRequest) => {
    if ("start" in request) return attempt(() => start(request.start));
    if ("kill" in request) return attempt(() => kill(request.kill, request.signal));
    if ("stop" in request) return stop();
    const { at } = request;
    if ("adopt" in request) return serve(at, new net.Socket({ fd: request.adopt }));
    const served = streams.get(at);
    if (!served) return;
    const { stream } = served;
    if ("write" in request) {
      // A write that fails would destroy the stream with what the process sent before its end.
      if (served.isLeft) return tell({ at, outcome: "unwritable" });
      const { length } = request.write;
      stream.write(request.write, () => tell({ at, written: length }));
    } else if ("taken" in request) {
      served.unread -= request.taken;
      if (served.unread < MOST_UNREAD) stream.resume();
    } else if (request.leave === "end") stream.end();
    else {
      streams.delete(at);
      // What was written still goes out.
      stream.destroySoon();
    }
  });
}
