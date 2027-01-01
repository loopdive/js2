// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A WASI command runs synchronously. A worker services each child even while the parent is in Wasm. */
import { childChannels, serve, transfer, type Mailbox } from "./command-mailbox.js";
import { bridgeStdio } from "./command-stdio.js";
import type { CommandSurroundings } from "./wasi-command.js";
type Load = (name: string) => unknown;
export type Stream = "ignore" | "inherit" | "pipe";

interface Launch {
  execPath: string;
  bootstrap: string;
  input: Uint8Array;
  streams: Stream[];
  timeout: number;
  words: Int32Array;
  box?: Mailbox;
  pipes?: Mailbox;
}

// Only the worker owns the ChildProcess. Signals travel to that object, never to a guest-provided pid.
// This function is serialized into the worker and must not capture any other code.
function supervise(
  { execPath, bootstrap, input, streams, timeout, words, box, pipes }: Launch,
  load: Load,
  relay: typeof serve,
  send: typeof transfer,
  bridge: typeof bridgeStdio,
): void {
  const { spawn } = load("node:child_process") as typeof import("node:child_process");
  const { parentPort } = load("node:worker_threads") as typeof import("node:worker_threads");
  const { constants } = load("node:os") as typeof import("node:os");
  const publish = (index: number, value: number) => {
    Atomics.store(words, index, value);
    Atomics.notify(words, index);
  };
  const child = spawn(
    execPath,
    ["--no-warnings", "--input-type=commonjs", "-e", bootstrap, box ? "family" : "upload"],
    {
      env: {},
      stdio: box ? [...streams, "pipe", "pipe"] : [...streams, "pipe"],
      timeout,
      killSignal: "SIGKILL",
    },
  );
  const upload = child.stdio[3] as import("node:stream").Writable | null;
  if (box && child.stdio[4]) relay(child.stdio[4] as import("node:stream").Duplex, (packet) => send(box, packet, load));
  // Node can emit the final pipe close after ChildProcess.close has closed
  // the mailbox. The parent ends all remaining streams on completion.
  if (pipes)
    bridge(child, pipes, (bytes) => {
      if (!Atomics.load(words, 1)) send(pipes, bytes, load);
    });
  // A signal can arrive while the image is still being transferred.
  upload?.on("error", () => {});
  child.once("error", () => {
    if (!child.pid) publish(0, -1);
  });
  child.once("close", (code, signal) => {
    publish(1, signal ? -constants.signals[signal] : (code ?? 1) + 1);
    box?.port.close();
    pipes?.port.close();
    parentPort!.close();
  });
  parentPort!.on("message", (signal: NodeJS.Signals | 0) => {
    const alive = child.exitCode === null && child.signalCode === null;
    publish(2, alive && child.kill(signal) ? 1 : -1);
  });
  if (child.pid) {
    publish(0, child.pid);
    upload!.end(input);
  }
}

const SOURCE = `const __name = value => value;
(${supervise})(require("node:worker_threads").workerData, require, ${serve}, ${transfer}, ${bridgeStdio});`;

interface Child {
  worker: import("node:worker_threads").Worker;
  /** pid, completion (exit + 1 or negative signal), reply to a signal. Zero means pending. */
  words: Int32Array;
  channels: ReturnType<typeof childChannels>;
}

function wait(words: Int32Array, index: number): number {
  Atomics.wait(words, index, 0, 5000);
  return Atomics.load(words, index);
}

export function commandChildren(
  load: Load,
  execPath: string,
  bootstrap: string,
  timeout: number,
  { allowChildTCP = false, maxChildren = 4 }: Pick<CommandSurroundings, "allowChildTCP" | "maxChildren"> = {},
) {
  if (!Number.isSafeInteger(maxChildren) || maxChildren < 1)
    throw new RangeError("maxChildren must be a positive safe integer");
  const { Worker } = load("node:worker_threads") as typeof import("node:worker_threads");
  const { signals } = (load("node:os") as typeof import("node:os")).constants;
  const children = new Map<number, Child>();
  let next = 0;
  return {
    start(image: () => Uint8Array<ArrayBuffer>, streams: Stream[], ipc = false) {
      if (
        !Array.isArray(streams) ||
        streams.length < 3 ||
        streams.length > 32 ||
        !streams.every((s, fd) => s === "ignore" || s === "pipe" || (fd < 3 && s === "inherit"))
      )
        return { denied: true };
      if (children.size >= maxChildren) return { error: -11 };
      const words = new Int32Array(new SharedArrayBuffer(12));
      const input = image();
      const standard = streams.slice(0, 3);
      const channels = childChannels(
        load,
        allowChildTCP || ipc || streams.includes("pipe", 3),
        standard.includes("pipe"),
      );
      const workerData: Launch = { execPath, bootstrap, input, streams: standard, timeout, words, ...channels?.remote };
      const transferList = [input.buffer, ...(channels?.ports ?? [])];
      const worker = new Worker(SOURCE, { eval: true, execArgv: [], workerData, transferList });
      worker.on("error", () => Atomics.compareExchange(words, 1, 0, 2));
      const pid = wait(words, 0);
      if (pid <= 0) {
        channels?.close();
        worker.postMessage("SIGKILL");
        return { error: -11 };
      }
      const id = ++next;
      children.set(id, { worker, words, channels });
      return { id, pid };
    },
    packet(request: Uint8Array) {
      const id = request.length < 5 ? 0 : new DataView(request.buffer, request.byteOffset).getUint32(1, true);
      return children.get(id)?.channels?.packet(request) ?? Uint8Array.of(0);
    },
    poll(id: number) {
      const child = children.get(id);
      if (!child) return { denied: true };
      const end = Atomics.load(child.words, 1);
      if (!end || child.channels?.pending()) return { pending: true };
      child.channels?.close();
      children.delete(id);
      if (end > 0) return { status: end - 1, signal: null };
      return { status: null, signal: Object.keys(signals).find((key) => signals[key as NodeJS.Signals] === -end) };
    },
    kill(id: number, signal: unknown) {
      const child = children.get(id);
      if (!child || Atomics.load(child.words, 1)) return { error: -3 };
      if (signal !== 0 && signal !== "SIGTERM" && signal !== "SIGKILL" && signal !== "SIGINT" && signal !== "SIGHUP")
        return { error: -22 };
      Atomics.store(child.words, 2, 0);
      child.worker.postMessage(signal);
      return { error: wait(child.words, 2) === 1 ? 0 : -3 };
    },
    close() {
      for (const { worker, channels } of children.values()) {
        channels?.close();
        worker.postMessage("SIGKILL");
      }
      children.clear();
    },
  };
}
