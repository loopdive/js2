// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10123) Runs a WASI command in Node. */
import type { ScriptCommand } from "../shared/contracts/script-command.js";
import type { EvalCommand } from "../shared/contracts/eval-command.js";
import type { THREAD_ERROR_STREAM } from "../shared/contracts/thread-host.js";
import type { SystemCalls } from "./child-streams.js";
import type { CommandPort } from "./command-port.js";

/** What a command sees of the system. */
export interface CommandSurroundings {
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  /** The folders that it may open, each by the name that it has for the command. */
  readonly preopens?: Readonly<Record<string, string>>;
  /** Absolute guest executable name. Grants starts of this command and registered children. */
  readonly selfSpawn?: string;
  /** Physical memory in bytes reported to node:os. WASI Preview 1 does not expose a total by itself. */
  readonly totalMemory?: number;
  /** Additional Wasm commands keyed by absolute guest entry path. Requires selfSpawn. */
  readonly childPrograms?: ReadonlyMap<string, Uint8Array>;
  /** Allow asynchronous starts of additional registered images. Self-execution is already granted by selfSpawn. */
  readonly allowAsyncSpawn?: boolean;
  /** Concurrent asynchronous children, across all entry paths. Defaults to four. */
  readonly maxChildren?: number;
  /** Allow asynchronous children to connect to loopback servers of the parent only. */
  readonly allowChildTCP?: boolean;
  /** Scripts with a specific argument spelling, cwd and dependency mode. */
  readonly childScripts?: readonly (ScriptCommand & { readonly binary: Uint8Array })[];
  /** Precompiled Node -e commands. Match the directory and all options through the source exactly. */
  readonly childEvaluations?: readonly (EvalCommand & { readonly binary: Uint8Array })[];
}

export interface EndedCommand {
  readonly exitCode: number;
  /** What it threw and nobody caught, if it did and is a thread that another program started. */
  readonly error?: string;
}

/** Its text is also part of the code of a thread (`thread-cluster.ts`), so it may use nothing from outside. */
export function runWasiCommand(
  { module, command, errorStream }: CommandToRun,
  imports: WebAssembly.Imports,
  load: (name: string) => unknown,
  port?: CommandPort,
): EndedCommand {
  const { WASI } = load("node:wasi") as typeof import("node:wasi");
  const { args = [], env = {}, preopens = {} } = command;
  const variables = { ...env, ...port?.variables };
  if (command.totalMemory !== undefined) {
    if (!Number.isSafeInteger(command.totalMemory) || command.totalMemory <= 0)
      throw new RangeError("totalMemory must be a positive safe integer in bytes");
    variables.JS2_WASI_TOTAL_MEMORY = String(command.totalMemory);
  }
  const wasi = new WASI({ version: "preview1", returnOnExit: true, args: [...args], env: variables, preopens });
  const system = wasi.getImportObject() as Record<"wasi_snapshot_preview1", Record<string, WebAssembly.ImportValue>>;
  const { wasi_snapshot_preview1: calls } = system;
  const write = calls.fd_write as (...operands: number[]) => number;
  const error: Uint8Array[] = [];
  const writeOrKeep = (stream: number, vectors: number, count: number, written: number): number => {
    if (stream !== errorStream) return write(stream, vectors, count, written);
    const { buffer } = instance.exports.memory as WebAssembly.Memory;
    const words = new Uint32Array(buffer, vectors, 2 * count);
    let size = 0;
    for (let index = 0; index < count; index++) {
      const [from, length] = [words[2 * index]!, words[2 * index + 1]!];
      error.push(new Uint8Array(buffer, from, length).slice());
      size += length;
    }
    new Uint32Array(buffer, written, 1)[0] = size;
    return 0;
  };
  // This WASI instance belongs to this command. Only replace the calls we intercept.
  calls.fd_write = writeOrKeep;
  port?.extend(calls as unknown as SystemCalls, () => instance.exports.memory as WebAssembly.Memory);
  const instance = new WebAssembly.Instance(module, { ...imports, ...system });
  const exitCode = Number(wasi.start(instance));
  // Its report is a line.
  return error.length ? { exitCode, error: Buffer.concat(error).toString().replace(/\n$/, "") } : { exitCode };
}

export interface CommandToRun {
  readonly module: WebAssembly.Module;
  readonly command: CommandSurroundings;
  readonly errorStream: typeof THREAD_ERROR_STREAM;
}
