// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A command may start exactly its own Wasm bytes, with fresh WASI state: and wait for its end, or run beside it. */
import type { ChildStream } from "./child-broker.js";
import type { ChildStreams, SystemCalls } from "./child-streams.js";
import type { CommandSurroundings } from "./wasi-command.js";

const DESCRIPTOR = 0x7fff_fffe;
const MAX_OUTPUT = 1024 * 1024;
const MAX_TIME = 30_000;

export interface CommandPort {
  /** What the command finds of it in its environment. */
  readonly variables: Readonly<Record<string, string>>;
  /** Puts itself before the calls of the host. */
  extend(calls: SystemCalls, memory: () => WebAssembly.Memory): void;
  /** Called when the command has ended. */
  settle(): void;
}

interface Request {
  file: string;
  args: string[];
  envPairs: string[];
  timeout?: number;
  maxBuffer?: number;
  /** For a process that runs beside the command: what its streams are. */
  streams?: ChildStream[];
  isDetached?: boolean;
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

/** Read metadata first, then each binary stream without a text conversion. */
function response(
  info: object,
  stdout: Uint8Array = Buffer.alloc(0),
  stderr: Uint8Array = Buffer.alloc(0),
): Uint8Array[] {
  const header = JSON.stringify({ ...info, out: stdout.length, err: stderr.length });
  return [Buffer.from(header), stdout, stderr].filter((part) => part.length);
}

/** The descriptor for `exchange`, by the one-vector reads and writes of the WASI library. */
function endpoint(exchange: (request: Uint8Array) => Uint8Array[], memory: () => WebAssembly.Memory): SystemCalls {
  let pending: Uint8Array[] = [];
  const transfer = (writing: boolean) => (_fd: number, vectors: number, count: number, size: number) => {
    if (count !== 1) return 28; // EINVAL
    const { buffer } = memory();
    const view = new DataView(buffer);
    if (vectors < 0 || size < 0 || vectors + 8 > buffer.byteLength || size + 4 > buffer.byteLength) return 21; // EFAULT
    const at = view.getUint32(vectors, true);
    const length = view.getUint32(vectors + 4, true);
    if (at + length > buffer.byteLength) return 21;
    if (length > 65536) return 28;
    const bytes = new Uint8Array(buffer, at, length);
    if (writing) {
      if (pending.length) return 10; // EBUSY
      pending = exchange(bytes);
      view.setUint32(size, length, true);
    } else {
      const first = pending[0];
      const used = Math.min(first?.length ?? 0, length);
      if (first) {
        bytes.set(first.subarray(0, used));
        if (used === first.length) pending.shift();
        else pending[0] = first.subarray(used);
      }
      view.setUint32(size, used, true);
    }
    return 0;
  };
  return { fd_read: transfer(false), fd_write: transfer(true) } as SystemCalls;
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
  const { spawnSync } = load("node:child_process") as typeof import("node:child_process");
  const { execPath } = load("node:process") as typeof import("node:process");
  const args = ["--no-warnings", "--input-type=commonjs", "-e", bootstrap];
  const denied = () => response({ denied: true });

  /** Runs the child to its end. */
  const wait = (child: CommandSurroundings, { timeout = 0, maxBuffer = MAX_OUTPUT }: Request): Uint8Array[] => {
    if (!isSize(timeout) || !isSize(maxBuffer)) return denied();
    const result = spawnSync(execPath, args, {
      env: {},
      input: Buffer.concat([headerOf(child), binary]),
      timeout: Math.min(timeout || MAX_TIME, MAX_TIME),
      maxBuffer: Math.min(maxBuffer || MAX_OUTPUT, MAX_OUTPUT),
    });
    const { status, signal, pid, error, stdout, stderr } = result;
    return response(
      { status, signal, pid, error: (error as NodeJS.ErrnoException | undefined)?.errno },
      stdout ?? undefined,
      stderr ?? undefined,
    );
  };
  /** Starts the child, whose own descriptors have the numbers of `kinds`. */
  const start = (child: CommandSurroundings, kinds: readonly ChildStream[], isDetached: boolean): Uint8Array[] => {
    if (
      !Array.isArray(kinds) ||
      kinds.length < 3 ||
      kinds.length > MOST_STREAMS ||
      !kinds.every((one) => KINDS.has(one))
    )
      return denied();
    const given = kinds.flatMap((kind, index) => (index > 2 && kind === "pipe" ? [index] : []));
    const image = [headerOf({ ...child, given }), binary];
    // The code of the child finds its image in the stream behind these.
    return response(
      streams.start({ file: execPath, args: [...args, String(kinds.length)], streams: kinds, isDetached, image }),
    );
  };
  const exchange = (bytes: Uint8Array): Uint8Array[] => {
    let request: Request | Kill | null;
    try {
      request = JSON.parse(Buffer.from(bytes).toString());
    } catch {
      return denied();
    }
    if (request && "kill" in request)
      return isSize(request.kill) && isSize(request.signal)
        ? response({ error: streams.kill(request.kill, request.signal) })
        : denied();
    const child = request && childCommand(request, executable, entry);
    if (!child) return denied();
    return request!.streams === undefined
      ? wait(child, request!)
      : start(child, request!.streams, request!.isDetached === true);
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
    settle: streams.settle,
  };
}
