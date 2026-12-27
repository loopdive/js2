// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9437) Compiles in a process that stays in the background for the next call: V8 has optimized the compiler there,
 * which no snapshot can store. Only compiling happens there. The program runs in the process that was called.
 *
 * A background compiler does one build at a time and listens on a socket whose name says whether it is free:
 * `<pid>.idle` or `<pid>.busy`. Renaming the file claims it, and only one process can succeed at that. A call that finds
 * no free one starts another, so there are never more than there were calls at the same time.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deserialize, serialize, setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { type Build, type BuildRequest, type BuildSupplies, buildProgram } from "./run-program.js";

const MB = 1024 * 1024;
/**
 * Memory is cleaned up from this heap on, not after every build: V8 throws optimized code away with the objects it was
 * made for, and the next build is slower for that.
 */
const HEAP_TO_CLEAN = 256 * MB;
/** A background compiler that then still holds more memory than this ends, and the next call starts a new one. */
const MOST_MEMORY = 900 * MB;

/** The sockets of this user's compilers that were started this way: an older build must not answer for a newer one. */
function socketFolder(serveArguments: readonly string[]): string {
  if (!process.getuid) throw new Error("a compiler in the background needs Linux or macOS");
  const user = process.getuid();
  const { size, mtimeMs } = statSync(process.execPath);
  const started = JSON.stringify([process.execPath, size, mtimeMs, ...serveArguments]);
  const key = createHash("sha256").update(started).digest("hex").slice(0, 12);
  const folder = join(tmpdir(), `js2-${user}-${key}`);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  // The folder for temporary files is open to all users, and what answers here is run.
  const found = lstatSync(folder);
  if (!found.isDirectory() || found.uid !== user || (found.mode & 0o077) !== 0)
    throw new Error(`${folder} is not private to this user`);
  return folder;
}

interface RemoteRequest extends BuildRequest {
  /** Where the call was made: `file` can be relative to it. */
  readonly directory: string;
}

const socketOf = (folder: string, pid: number, state: "idle" | "busy"): string => join(folder, `${pid}.${state}`);

/** Renames the socket of a compiler; false: it no longer had the state `from`. */
function changeState(folder: string, pid: number, from: "idle" | "busy", to: "idle" | "busy"): boolean {
  try {
    renameSync(socketOf(folder, pid, from), socketOf(folder, pid, to));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** Everything the other side sends. (Reading a socket with `for await` would close it for the answer as well.) */
function readAll(socket: Socket): Promise<Buffer> {
  const chunks: Buffer[] = [];
  socket.on("data", (chunk: Buffer) => chunks.push(chunk));
  return new Promise((resolve, reject) => {
    socket.once("end", () => resolve(Buffer.concat(chunks)));
    socket.once("error", reject);
  });
}

/** Runs in the background and answers builds in `folder` until `idleMs` pass without one or it holds `mostMemory`. */
export function serveBuilds(
  folder: string,
  idleMs: number,
  supplies: BuildSupplies,
  mostMemory: number = MOST_MEMORY,
): void {
  const { pid } = process;
  setFlagsFromString("--expose-gc");
  const collectGarbage = runInNewContext("gc") as () => void;

  const stop = (): void => {
    rmSync(socketOf(folder, pid, "busy"), { force: true });
    process.exit();
  };
  let waiting: NodeJS.Timeout | undefined;
  const waitForCall = (then: () => void): void => {
    clearTimeout(waiting);
    waiting = setTimeout(then, idleMs);
  };
  // A call that claimed this compiler at the last moment is still answered, unless it ended before it connected.
  const stopWhenIdle = (): void => (changeState(folder, pid, "idle", "busy") ? stop() : waitForCall(stop));

  let openAnswers = 0;
  const answer = async (socket: Socket): Promise<void> => {
    clearTimeout(waiting);
    openAnswers++;
    socket.once("close", () => {
      // (#9815) The next call can be answered already, and a process that ends would cut that answer off.
      if (--openAnswers > 0) return;
      if (process.memoryUsage().heapUsed > HEAP_TO_CLEAN) collectGarbage();
      if (process.memoryUsage.rss() > mostMemory) stopWhenIdle();
      else waitForCall(stopWhenIdle);
    });
    const { directory, ...request } = deserialize(await readAll(socket)) as RemoteRequest;
    process.chdir(directory);
    // `ps` shows what is compiled, as for a call that compiles itself.
    process.title = `js2 ${request.file}`;
    const build = await buildProgram({ ...request, ...supplies }).catch(
      (error: unknown): Build => ({ failure: `js2: ${error instanceof Error ? error.message : String(error)}` }),
    );
    const answered = serialize(build);
    process.chdir("/");
    process.title = "js2 idle";
    // Free before the call ends, so that the call after it finds this compiler. It waits while memory is cleaned up.
    changeState(folder, pid, "busy", "idle");
    socket.end(answered);
  };

  createServer({ allowHalfOpen: true }, (socket) => {
    socket.on("error", () => {}); // The call has ended; the next one is answered all the same.
    void answer(socket);
  }).listen(socketOf(folder, pid, "busy"), () => {
    waitForCall(stop);
    process.stdout.end("ready");
  });
}

/** Starts a compiler in the background, already claimed, and answers its process id once it listens. */
async function startCompiler(folder: string, serveArguments: readonly string[]): Promise<number> {
  const started = spawn(process.execPath, [...serveArguments, folder], {
    detached: true,
    stdio: ["ignore", "pipe", "ignore"],
  });
  started.unref();
  for await (const _ready of started.stdout) return started.pid!;
  throw new Error("the compiler in the background does not start");
}

/** Claims a free compiler and connects to it. One that was killed leaves its socket behind, which is removed. */
async function claimCompiler(folder: string): Promise<{ pid: number; socket: Socket } | undefined> {
  for (const name of readdirSync(folder)) {
    if (!name.endsWith(".idle")) continue;
    const pid = Number.parseInt(name, 10);
    if (!changeState(folder, pid, "idle", "busy")) continue;
    const socket = await connectTo(folder, pid).catch(() => undefined);
    if (socket) return { pid, socket };
    rmSync(socketOf(folder, pid, "busy"), { force: true });
  }
  return undefined;
}

function connectTo(folder: string, pid: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect({ path: socketOf(folder, pid, "busy"), allowHalfOpen: true }, () => resolve(socket));
    socket.once("error", reject);
  });
}

/** Builds in a background compiler. With `serveArguments` and a folder, this executable calls `serveBuilds`. */
export async function buildOnWarmCompiler(
  { file, module, prefer }: BuildRequest,
  serveArguments: readonly string[],
): Promise<Build> {
  const folder = socketFolder(serveArguments);
  let compiler = await claimCompiler(folder);
  if (!compiler) {
    const pid = await startCompiler(folder, serveArguments);
    compiler = { pid, socket: await connectTo(folder, pid) };
  }
  const { pid, socket } = compiler;
  const forgetCompiler = (): void => rmSync(socketOf(folder, pid, "busy"), { force: true });
  // Who stops this call, for example because it took too long, stops its build too.
  const stopBuild = (signal: NodeJS.Signals): void => {
    process.kill(pid, "SIGKILL");
    forgetCompiler();
    process.removeListener(signal, stopBuild);
    process.kill(process.pid, signal);
  };
  const signals = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
  for (const signal of signals) process.on(signal, stopBuild);
  try {
    socket.end(serialize({ directory: process.cwd(), file, module, prefer } satisfies RemoteRequest));
    const answered = await readAll(socket);
    if (answered.length === 0) {
      forgetCompiler();
      throw new Error("the compiler in the background was stopped");
    }
    return deserialize(answered) as Build;
  } finally {
    // From here on the program runs, and a signal has to end it at once.
    for (const signal of signals) process.removeListener(signal, stopBuild);
  }
}
