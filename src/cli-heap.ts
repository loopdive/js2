// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9989) Node stops a process whose heap reaches 2 to 4 GB, also on a machine with more. A bundle of a megabyte needs
 * about 9 GB, so for a large source the command starts itself again with a heap that the machine can hold.
 */
import { spawn } from "node:child_process";
import { constants, totalmem } from "node:os";
import { basename } from "node:path";
import { getHeapStatistics } from "node:v8";

/** Acorn, 230,000 characters, stays below 1.5 GB. */
const LARGE_SOURCE = 200_000;
/** The rest is for the system and for what the process keeps beside its heap. */
const SHARE_OF_MEMORY = 0.75;
const LIMIT_FLAG = /--max[-_](old[-_]space|heap)[-_]size/;

interface Machine {
  /** Bytes that the process may use. */
  readonly memory: number;
  /** Bytes at which Node stops it. */
  readonly heapLimit: number;
  /** The flags of Node, from the command line and the environment. */
  readonly nodeFlags: string;
}

/** The heap in megabytes for a source of `length` characters; undefined where the present one is enough or was chosen. */
export function heapForSource(length: number, { memory, heapLimit, nodeFlags }: Machine): number | undefined {
  const heap = memory * SHARE_OF_MEMORY;
  if (length < LARGE_SOURCE || heap <= heapLimit || LIMIT_FLAG.test(nodeFlags)) return undefined;
  return Math.floor(heap / 2 ** 20);
}

function thisMachine(): Machine {
  // Node 20 has none. Without a container's limit it answers 0 or more than there is.
  const allowed = process.constrainedMemory?.() || Infinity;
  return {
    memory: Math.min(allowed, totalmem()),
    heapLimit: getHeapStatistics().heap_size_limit,
    nodeFlags: [...process.execArgv, process.env.NODE_OPTIONS ?? ""].join(" "),
  };
}

/** Returns where the source can be compiled in this process. Else the process ends with what the new one answers. */
export async function ensureHeapFor(source: string): Promise<void> {
  // Bun, Deno and a command with Node built in take no such flag.
  if (!/^node(\.exe)?$/i.test(basename(process.execPath))) return;
  const heap = heapForSource(source.length, thisMachine());
  if (heap === undefined) return;
  const flags = [...process.execArgv, `--max-old-space-size=${heap}`];
  const child = spawn(process.execPath, [...flags, ...process.argv.slice(1)], { stdio: "inherit" });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => child.kill(signal));
  const status = await new Promise<number>((done, fail) => {
    child.on("error", fail);
    child.on("exit", (code, signal) => done(code ?? 128 + constants.signals[signal!]));
  });
  process.exit(status);
}
