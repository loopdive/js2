/**
 * The compiler behind HTTP, for the container. A connection that stays open for a build of ten minutes breaks easily,
 * so the client starts a build and asks for it until it is there:
 *
 *   POST /<key>/<build>       starts the build of the program in the body (JSON)
 *   GET  /<key>/<build>       202 while it runs, 422 with the message if it failed, else 200 with the export names
 *   GET  /<key>/<build>.wasm  the module, once: the server then forgets the build
 */
import { createServer } from "node:http";
import { totalmem } from "node:os";
import { join } from "node:path";
import { json } from "node:stream/consumers";
import { setTimeout as wait } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { BUILDS, type Build, type Compiled } from "./compile.ts";
import type { Program } from "./program.ts";

/** How long a question waits for the build before it is answered with 202. */
const PATIENCE_MS = 10_000;
/** The rest is for wasm-opt, whose memory lies outside the heap, and for the system. */
const HEAP_MB = Math.floor((totalmem() / 2 ** 20) * 0.7);
const BUILD_PATH = new RegExp(`^/([0-9a-f]+/(${BUILDS.join("|")}))(\\.wasm)?$`);

let thread: Worker | undefined;

/** One at a time: two large programs together would need twice the memory. */
function compileInThread(program: Program, build: Build): Promise<Compiled> {
  thread ??= new Worker(join(import.meta.dirname, "compile-thread.mjs"), {
    resourceLimits: { maxOldGenerationSizeMb: HEAP_MB },
  });
  const running = thread;
  return new Promise((resolve, reject) => {
    const onMessage = ({ compiled, failure }: { compiled?: Compiled; failure?: string }) => {
      running.off("error", onError);
      if (compiled) resolve(compiled);
      else reject(new Error(failure));
    };
    const onError = (error: NodeJS.ErrnoException) => {
      thread = undefined;
      const outOfMemory = error.code === "ERR_WORKER_OUT_OF_MEMORY";
      reject(outOfMemory ? new Error(`The program needs more than ${HEAP_MB} MB of memory to compile`) : error);
    };
    running.once("message", onMessage);
    running.once("error", onError);
    running.postMessage({ program, build });
  });
}

const builds = new Map<string, Promise<Compiled>>();
let last: Promise<unknown> = Promise.resolve();

function startBuild(name: string, program: Program, build: Build): void {
  const compiled = last.then(() => compileInThread(program, build));
  last = compiled.catch(() => {});
  builds.set(name, compiled);
}

export const compileServer = createServer(async (request, response) => {
  const answer = (status: number, body?: string | Uint8Array) => response.writeHead(status).end(body);
  // The Worker asks this way whether the container is ready.
  if (request.url === "/") return answer(200);
  const [, name, build, wasm] = BUILD_PATH.exec(request.url!) ?? [];
  if (!name) return answer(404);
  if (request.method === "POST") {
    if (!builds.has(name)) startBuild(name, (await json(request)) as Program, build as Build);
    return answer(202);
  }
  const running = builds.get(name);
  if (!running) return answer(404);
  try {
    const compiled = await Promise.race([running, wait(PATIENCE_MS)]);
    if (!compiled) return answer(202);
    if (!wasm) return answer(200, JSON.stringify(compiled.exports));
    builds.delete(name);
    return answer(200, compiled.binary);
  } catch (error) {
    builds.delete(name);
    return answer(422, (error as Error).message);
  }
});

if (process.env.PORT) compileServer.listen(Number(process.env.PORT));
