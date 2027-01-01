// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A command may start its own or explicitly registered Wasm bytes, with fresh WASI state, and goes on beside it. */
import { prepareLaunch, type LaunchRequest } from "./command-launch.js";
import { commandChildren } from "./command-children.js";
import type { ChildStream } from "./child-broker.js";
import type { ChildStreams, SystemCalls } from "./child-streams.js";
import { overVectors } from "./guest-vectors.js";
import type { CommandSurroundings } from "./wasi-command.js";

const DESCRIPTOR = 0x7fff_fffe;

export interface CommandPort {
  /** What the command finds of it in its environment. */
  readonly variables: Readonly<Record<string, string>>;
  /** Puts itself before the calls of the host. */
  extend(calls: SystemCalls, memory: () => WebAssembly.Memory): void;
  /** Called when the command has ended. */
  end(): void;
}

interface Kill {
  kill: number;
  signal: number;
}

/** What a child gets, with the numbers of the streams behind the first three that it has from its parent. */
export interface ChildCommand extends CommandSurroundings {
  readonly given?: readonly number[];
}

const headerOf = (child: ChildCommand): Uint8Array => Buffer.from(`${JSON.stringify(child)}\n`);

/** The descriptor for `exchange`, by the one-vector reads and writes of the WASI library. */
export function endpoint(
  exchange: (request: Uint8Array) => object,
  memory: () => WebAssembly.Memory,
  vectors: typeof overVectors,
): SystemCalls {
  const ERROR = { busy: -10, invalid: -28 };
  let pending = Buffer.alloc(0);
  const transfer = (move: (bytes: Uint8Array) => number) =>
    vectors(memory, (_, parts) => {
      const [bytes] = parts;
      return bytes === undefined || parts.length > 1 || bytes.length > 65536 ? ERROR.invalid : move(bytes);
    });
  return {
    fd_read: transfer((bytes) => {
      const part = pending.subarray(0, bytes.length);
      bytes.set(part);
      pending = pending.subarray(part.length);
      return part.length;
    }),
    fd_write: transfer((bytes) => {
      if (pending.length > 0) return ERROR.busy;
      const response = exchange(bytes);
      pending = response instanceof Uint8Array ? Buffer.from(response) : Buffer.from(JSON.stringify(response));
      return bytes.length;
    }),
  };
}

type Load = (name: string) => unknown;

/** The code with which a child starts, and what has the streams of those that run beside the command. */
export interface ChildHost {
  readonly bootstrap: string;
  readonly tcpBootstrap?: string;
  readonly streams: ChildStreams;
}

const isSize = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const KINDS: ReadonlySet<unknown> = new Set<ChildStream>(["pipe", "ignore", 0, 1, 2]);
/** Enough for the three of every process and what a program may add, few enough for the descriptors of the host. */
const MOST_STREAMS = 32;

export function commandPort(
  binary: Uint8Array,
  command: CommandSurroundings,
  { bootstrap, streams, tcpBootstrap }: ChildHost,
  load: Load,
): CommandPort {
  const prepare = prepareLaunch(binary, command);
  const executable = command.selfSpawn!;
  const { execPath } = load("node:process") as typeof import("node:process");
  const args = ["--no-warnings", "--input-type=commonjs", "-e", bootstrap];
  const family = tcpBootstrap ? commandChildren(load, execPath, tcpBootstrap, 30000, command) : undefined;
  const denied = { denied: true };

  /** Starts the child, whose own descriptors have the numbers of `kinds`. */
  const start = (child: CommandSurroundings, program: Uint8Array, request: LaunchRequest): object => {
    const kinds = request.streams;
    if (
      !Array.isArray(kinds) ||
      kinds.length < 3 ||
      kinds.length > MOST_STREAMS ||
      !kinds.every((one) => KINDS.has(one))
    )
      return denied;
    if (request.op === "start") {
      if (!family || kinds.some((kind, fd) => typeof kind === "number" && kind !== fd)) return denied;
      const channels = kinds.map((kind, fd) =>
        typeof kind === "number"
          ? "inherit"
          : request.ipc && String(fd) === child.env?.NODE_CHANNEL_FD
            ? "ignore"
            : kind,
      );
      return family.start(
        () => {
          const header = headerOf(child);
          const data = new Uint8Array(header.length + program.length);
          data.set(header);
          data.set(program, header.length);
          return data;
        },
        channels,
        request.ipc === true,
      );
    }
    const given = kinds.flatMap((kind, index) => (index > 2 && kind === "pipe" ? [index] : []));
    const image = [headerOf({ ...child, given }), program];
    // The code of the child finds its image in the stream behind these, and its lifeline after it.
    return streams.start({ file: execPath, args: [...args, String(kinds.length)], streams: kinds, image });
  };
  const exchange = (bytes: Uint8Array): object => {
    if (family && bytes[0] === 255) return family.packet(bytes);
    let request: LaunchRequest | Kill | null;
    try {
      request = JSON.parse(Buffer.from(bytes).toString());
    } catch {
      return denied;
    }
    if (typeof request !== "object" || request === null) return denied;
    if ("kill" in request)
      return isSize(request.kill) && isSize(request.signal)
        ? { error: streams.kill(request.kill, request.signal) }
        : denied;
    if (request.op === "poll") return family?.poll(request.id) ?? denied;
    if (request.op === "kill") return family?.kill(request.id, request.signal) ?? denied;
    if (request.op !== undefined && request.op !== "start") return denied;
    const image = prepare(request);
    if (!image || "readMap" in image) return image ?? denied;
    return start(image.child, image.binary, request);
  };
  return {
    variables: {
      JS2_WASI_EXEC_PATH: executable,
      JS2_WASI_SPAWN_FD: String(DESCRIPTOR),
      ...(family && { JS2_WASI_TCP_FD: String(DESCRIPTOR) }),
    },
    extend(calls, memory) {
      for (const [name, transfer] of Object.entries(endpoint(exchange, memory, overVectors))) {
        const host = calls[name]!;
        calls[name] = (fd, ...operands) => (fd === DESCRIPTOR ? transfer : host)(fd!, ...operands);
      }
      streams.extend(calls, memory);
    },
    end() {
      family?.close();
      streams.end();
    },
  };
}
