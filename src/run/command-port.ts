// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Each approved entry runs its own Wasm bytes with fresh WASI state. */
import { prepareLaunch, type LaunchRequest } from "./command-launch.js";
import { commandChildren } from "./command-children.js";
import type { CommandSurroundings } from "./wasi-command.js";

const DESCRIPTOR = 0x7fff_fffe;
const MAX_OUTPUT = 1024 * 1024;
const MAX_TIME = 30_000;

export interface CommandPort {
  readonly descriptor: number;
  readonly family?: "parent" | "child";
  close?(): void;
  readonly calls: (memory: () => WebAssembly.Memory) => WebAssembly.ModuleImports;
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

/** One-vector reads and writes of the WASI library. Also serialized into the child launcher. */
export function endpoint(
  exchange: (request: Uint8Array) => Uint8Array[],
  descriptor: number,
  family?: CommandPort["family"],
): CommandPort {
  return {
    descriptor,
    family,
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
  root: Uint8Array,
  command: CommandSurroundings,
  bootstrap: string,
  load: Load,
): CommandPort {
  const prepare = prepareLaunch(root, command);
  const { spawnSync } = load("node:child_process") as typeof import("node:child_process");
  const { execPath } = load("node:process") as typeof import("node:process");
  const children = command.allowAsyncSpawn ? commandChildren(load, execPath, bootstrap, MAX_TIME, command) : undefined;
  const exchange = (bytes: Uint8Array): Uint8Array[] => {
    if (children && bytes[0] === 255) return [children.packet(bytes)];
    let request: LaunchRequest;
    try {
      request = JSON.parse(Buffer.from(bytes).toString());
    } catch {
      return response({ denied: true });
    }
    if (request?.op === "poll") return response(children?.poll(request.id) ?? { denied: true });
    if (request?.op === "kill") return response(children?.kill(request.id, request.signal) ?? { denied: true });
    const input = prepare(request);
    if (!input) return response({ denied: true });
    if (typeof input !== "function") return response(input);
    if (request.op === "start")
      return response(children?.start(input, request.streams, request.ipc === true) ?? { denied: true });
    if (request.op !== undefined) return response({ denied: true });
    const { timeout = 0, maxBuffer = MAX_OUTPUT } = request;
    if (!Number.isSafeInteger(timeout) || timeout < 0 || !Number.isSafeInteger(maxBuffer) || maxBuffer < 0)
      return response({ denied: true });
    const result = spawnSync(execPath, ["--no-warnings", "--input-type=commonjs", "-e", bootstrap], {
      env: {},
      input: input(),
      timeout: Math.min(timeout || MAX_TIME, MAX_TIME),
      maxBuffer: Math.min(maxBuffer || MAX_OUTPUT, MAX_OUTPUT),
    });
    const { status, signal, pid, error, stdout, stderr } = result;
    // Keep the numeric field for older guests. New guests resolve the portable name in their own libuv table.
    const failure = error as NodeJS.ErrnoException | undefined;
    return response(
      { status, signal, pid, error: failure?.errno, errorCode: failure?.code },
      stdout ?? undefined,
      stderr ?? undefined,
    );
  };
  return {
    ...endpoint(exchange, DESCRIPTOR, children && command.allowChildTCP ? "parent" : undefined),
    close: children?.close,
  };
}
