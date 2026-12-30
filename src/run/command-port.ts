// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A command may restart exactly its own Wasm bytes, once per call, with fresh WASI state. */
import type { CommandSurroundings } from "./wasi-command.js";

const DESCRIPTOR = 0x7fff_fffe;
const MAX_OUTPUT = 1024 * 1024;
const MAX_TIME = 30_000;

export interface CommandPort {
  readonly descriptor: number;
  readonly calls: (memory: () => WebAssembly.Memory) => WebAssembly.ModuleImports;
}

interface Request {
  file: string;
  args: string[];
  envPairs: string[];
  timeout?: number;
  maxBuffer?: number;
}

const texts = (items: unknown): items is string[] =>
  Array.isArray(items) && items.every((s) => typeof s === "string" && !s.includes("\0"));

/** Guest names and values go to WASI only, never the executable, flags or environment of the host. */
function childCommand(request: Request, executable: string, entry: string): CommandSurroundings | undefined {
  if (
    !request ||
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

/** Read metadata first, then each binary stream without a text conversion. */
function response(
  info: object,
  stdout: Uint8Array = Buffer.alloc(0),
  stderr: Uint8Array = Buffer.alloc(0),
): Uint8Array[] {
  const header = JSON.stringify({ ...info, out: stdout.length, err: stderr.length });
  return [Buffer.from(header), stdout, stderr].filter((part) => part.length);
}

/** Use the one-vector reads and writes of the WASI library. Only the opted-in parent gets this endpoint. */
function endpoint(exchange: (request: Uint8Array) => Uint8Array[]): CommandPort {
  return {
    descriptor: DESCRIPTOR,
    calls(memory) {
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
      return { fd_read: transfer(false), fd_write: transfer(true) };
    },
  };
}

type Load = (name: string) => unknown;

export function commandPort(
  binary: Uint8Array,
  command: CommandSurroundings,
  bootstrap: string,
  load: Load,
): CommandPort {
  const executable = command.selfSpawn!;
  const entry = command.args?.[0];
  if (!executable.startsWith("/") || !entry?.startsWith("/") || executable.includes("\0") || entry.includes("\0"))
    throw new TypeError("selfSpawn requires absolute guest executable and entry paths");
  const { spawnSync } = load("node:child_process") as typeof import("node:child_process");
  const { execPath } = load("node:process") as typeof import("node:process");
  const exchange = (bytes: Uint8Array): Uint8Array[] => {
    let request: Request;
    try {
      request = JSON.parse(Buffer.from(bytes).toString());
    } catch {
      return response({ denied: true });
    }
    const child = childCommand(request, executable, entry);
    if (!child) return response({ denied: true });
    const { timeout = 0, maxBuffer = MAX_OUTPUT } = request;
    if (!Number.isSafeInteger(timeout) || timeout < 0 || !Number.isSafeInteger(maxBuffer) || maxBuffer < 0)
      return response({ denied: true });
    const header = Buffer.from(JSON.stringify({ ...child, totalMemory: command.totalMemory }) + "\n");
    const result = spawnSync(execPath, ["--no-warnings", "--input-type=commonjs", "-e", bootstrap], {
      env: {},
      input: Buffer.concat([header, binary]),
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
  return endpoint(exchange);
}
