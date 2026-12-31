// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A command may start exactly its own Wasm bytes, with fresh WASI state, and goes on beside it. */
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

interface Request {
  file: string;
  args: string[];
  envPairs: string[];
  /** What its own descriptors are, from 0. */
  streams: ChildStream[];
}
interface Kill {
  kill: number;
  signal: number;
}

/** What a child gets, with the numbers of the streams behind the first three that it has from its parent. */
export interface ChildCommand extends CommandSurroundings {
  readonly given?: readonly number[];
}

const texts = (items: unknown): items is string[] =>
  Array.isArray(items) && items.every((s) => typeof s === "string" && !s.includes("\0"));

/** Guest names and values go to WASI only, never the executable, flags or environment of the host. */
function childCommand(request: Request, executable: string, entry: string): CommandSurroundings | undefined {
  if (
    request.file !== executable ||
    !texts(request.args) ||
    request.args[0] !== executable ||
    request.args[1] !== entry ||
    !texts(request.envPairs)
  )
    return undefined;
  const env: Record<string, string> = Object.create(null);
  for (const pair of request.envPairs) {
    const split = pair.indexOf("=");
    if (split < 1) return undefined;
    const key = pair.slice(0, split);
    if (key !== "JS2_WASI_SPAWN_FD") env[key] = pair.slice(split + 1);
  }
  env.JS2_WASI_EXEC_PATH = executable;
  return { args: request.args.slice(1), env };
}

const headerOf = (child: ChildCommand): Uint8Array => Buffer.from(`${JSON.stringify(child)}\n`);

/** The descriptor for `exchange`, by the one-vector reads and writes of the WASI library. */
function endpoint(exchange: (request: Uint8Array) => object, memory: () => WebAssembly.Memory): SystemCalls {
  const ERROR = { busy: -10, invalid: -28 };
  let pending = Buffer.alloc(0);
  const transfer = (move: (bytes: Uint8Array) => number) =>
    overVectors(memory, (_, parts) => {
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
      pending = Buffer.from(JSON.stringify(exchange(bytes)));
      return bytes.length;
    }),
  };
}

type Load = (name: string) => unknown;

/** The code with which a child starts, and what has the streams of those that run beside the command. */
export interface ChildHost {
  readonly bootstrap: string;
  readonly streams: ChildStreams;
}

const isSize = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const KINDS: ReadonlySet<unknown> = new Set<ChildStream>(["pipe", "ignore", 0, 1, 2]);
/** Enough for the three of every process and what a program may add, few enough for the descriptors of the host. */
const MOST_STREAMS = 32;

export function commandPort(
  binary: Uint8Array,
  command: CommandSurroundings,
  { bootstrap, streams }: ChildHost,
  load: Load,
): CommandPort {
  const executable = command.selfSpawn!;
  const entry = command.args?.[0];
  if (!executable.startsWith("/") || !entry?.startsWith("/") || executable.includes("\0") || entry.includes("\0"))
    throw new TypeError("selfSpawn requires absolute guest executable and entry paths");
  const { execPath } = load("node:process") as typeof import("node:process");
  const args = ["--no-warnings", "--input-type=commonjs", "-e", bootstrap];
  const denied = { denied: true };

  /** Starts the child, whose own descriptors have the numbers of `kinds`. */
  const start = (child: CommandSurroundings, kinds: readonly ChildStream[]): object => {
    if (
      !Array.isArray(kinds) ||
      kinds.length < 3 ||
      kinds.length > MOST_STREAMS ||
      !kinds.every((one) => KINDS.has(one))
    )
      return denied;
    const given = kinds.flatMap((kind, index) => (index > 2 && kind === "pipe" ? [index] : []));
    const image = [headerOf({ ...child, given }), binary];
    // The code of the child finds its image in the stream behind these, and its lifeline after it.
    return streams.start({ file: execPath, args: [...args, String(kinds.length)], streams: kinds, image });
  };
  const exchange = (bytes: Uint8Array): object => {
    let request: Request | Kill | null;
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
    const child = childCommand(request, executable, entry);
    return child ? start(child, request.streams) : denied;
  };
  return {
    variables: { JS2_WASI_EXEC_PATH: executable, JS2_WASI_SPAWN_FD: String(DESCRIPTOR) },
    extend(calls, memory) {
      for (const [name, transfer] of Object.entries(endpoint(exchange, memory))) {
        const host = calls[name]!;
        calls[name] = (fd, ...operands) => (fd === DESCRIPTOR ? transfer : host)(fd!, ...operands);
      }
      streams.extend(calls, memory);
    },
    end: streams.end,
  };
}
