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
  /** A stream that this process got from the one that started it. */
  | { readonly adopt: number; readonly at: number }
  | { readonly at: number; readonly write: Uint8Array }
  | { readonly at: number; readonly taken: number }
  | { readonly at: number; readonly leave: "end" | "close" };

export interface StartedProcess {
  readonly file: string;
  readonly args: readonly string[];
  readonly streams: readonly ChildStream[];
  readonly isDetached: boolean;
  /** The numbers of `streams`, and behind them that of the stream that says how the process ended. */
  readonly first: number;
  /** What the process reads first, from a stream behind `streams`. */
  readonly image: readonly Uint8Array[];
}

/** What it tells: how a start or a `kill` went, or what happened to a stream. */
export type BrokerNews =
  | { readonly pid?: number; readonly error?: number }
  | { readonly at: number; readonly bytes: Uint8Array }
  | { readonly at: number; readonly written: number }
  | { readonly at: number; readonly outcome: "end" | "error" };

/** The text of this function is the code of the thread, so it uses nothing from outside. */
export function serveChildren(port: MessagePort, news: Int32Array, load: (name: string) => unknown): void {
  const { spawn } = load("node:child_process") as typeof import("node:child_process");
  const net = load("node:net") as typeof import("node:net");
  /** As much as the command may leave unread before the other side has to wait. */
  const MOST_UNREAD = 1024 * 1024;
  const streams = new Map<number, { readonly stream: Socket; unread: number }>();
  const processes = new Map<number, ReturnType<typeof spawn>>();

  const tell = (one: BrokerNews): void => {
    port.postMessage(one);
    Atomics.add(news, 0, 1);
    Atomics.notify(news, 0);
  };
  const errorOf = (reason: unknown): number => (reason as NodeJS.ErrnoException).errno ?? -1;

  const serve = (at: number, stream: Socket): void => {
    const served = { stream, unread: 0 };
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
  const start = ({ file, args, streams: kinds, isDetached: detached, first, image }: StartedProcess): void => {
    const child = spawn(file, args, { env: {}, detached, stdio: [...kinds, "pipe"] });
    child.on("error", () => {});
    if (child.pid === undefined) {
      child.once("error", (reason) => tell({ error: errorOf(reason) }));
      return;
    }
    const { pid, stdio } = child;
    processes.set(pid, child);
    for (const [index, kind] of kinds.entries()) if (kind === "pipe") serve(first + index, stdio[index] as Socket);
    const feed = stdio[kinds.length] as Socket;
    // It may end before it has read all.
    feed.on("error", () => {});
    for (const part of image) feed.write(part);
    feed.end();
    child.on("exit", (status, signal) => {
      processes.delete(pid);
      const at = first + kinds.length;
      tell({ at, bytes: new TextEncoder().encode(JSON.stringify({ status, signal })) });
      tell({ at, outcome: "end" });
    });
    tell({ pid });
  };
  const kill = (pid: number, signal: number): void => {
    try {
      tell({ error: processes.get(pid)?.kill(signal) ? 0 : -3 });
    } catch (reason) {
      tell({ error: errorOf(reason) });
    }
  };

  port.on("message", (request: BrokerRequest) => {
    if ("start" in request) return start(request.start);
    if ("kill" in request) return kill(request.kill, request.signal);
    const { at } = request;
    if ("adopt" in request) return serve(at, new net.Socket({ fd: request.adopt }));
    const served = streams.get(at);
    if (!served) return;
    const { stream } = served;
    if ("write" in request) {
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
