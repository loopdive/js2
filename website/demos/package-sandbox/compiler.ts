// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9909) The page's side of the workers: two compilers, so that a list does not wait for a build, and the runs. */
import type { CodeReach } from "../../../src/reach/package-reach.js";
import type { CompilerAnswer, CompilerRequest } from "./compiler-worker.js";
import type { Asked } from "./door.js";
import type { Files } from "./packages.js";
import type { RunMessage, RunRequest } from "./run-worker.js";

class Compiler {
  private readonly worker = new Worker(new URL("./compiler-worker.ts", import.meta.url), { type: "module" });
  private readonly waiting = new Map<number, (answer: CompilerAnswer) => void>();
  private asked = 0;
  private readonly broken: Promise<never>;

  constructor() {
    this.worker.addEventListener("message", ({ data }: MessageEvent<CompilerAnswer>) => {
      this.waiting.get(data.id)?.(data);
      this.waiting.delete(data.id);
    });
    this.broken = new Promise((_, reject) =>
      this.worker.addEventListener("error", ({ message }) =>
        reject(new Error(message || "The compiler did not start. It needs a browser with WebAssembly GC.")),
      ),
    );
    this.broken.catch(() => {});
  }

  async ask(work: CompilerRequest["work"], files: Files, entry: string): Promise<CompilerAnswer> {
    const id = this.asked++;
    const answer = new Promise<CompilerAnswer>((resolve) => this.waiting.set(id, resolve));
    this.worker.postMessage({ id, work, files, entry } satisfies CompilerRequest);
    const found = await Promise.race([answer, this.broken]);
    if ("error" in found) throw new Error(found.error);
    return found;
  }
}

const lists = new Compiler();
const builds = new Compiler();

export async function reachOf(files: Files, entry: string): Promise<CodeReach> {
  const answer = await lists.ask("reach", files, entry);
  return (answer as Extract<CompilerAnswer, { reach: unknown }>).reach;
}

export interface Built {
  readonly binary: Uint8Array;
  readonly time: number;
}

const built = new Map<string, Promise<Built>>();

/** The same files are compiled once. */
export function buildOf(files: Files, entry: string): Promise<Built> {
  const key = JSON.stringify([entry, files]);
  let found = built.get(key);
  if (!found) {
    found = builds.ask("build", files, entry) as Promise<CompilerAnswer & Built>;
    built.set(key, found);
  }
  return found;
}

/** The most that a call may take, and that its package may go on for afterwards, in milliseconds. */
export const LIMIT = 3000;

/** A worker that runs packages, one call at a time. It ends with `signal`, or by itself when a call takes too long. */
export class Runner {
  private readonly worker = new Worker(new URL("./run-worker.ts", import.meta.url), { type: "module" });

  constructor(private readonly signal: AbortSignal) {
    signal.addEventListener("abort", () => this.worker.terminate());
  }

  run(request: RunRequest, onAsked: (asked: Asked) => void): Promise<unknown> {
    const { worker, signal } = this;
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (how: () => void): void => {
        clearTimeout(timer);
        how();
      };
      signal.addEventListener("abort", () => finish(() => reject(signal.reason)));
      worker.onerror = ({ message }) => finish(() => reject(new Error(message || "The worker did not start")));
      worker.onmessage = ({ data }: MessageEvent<RunMessage>) => {
        // What the worker said before its end can arrive after it.
        if (signal.aborted) return;
        if ("asked" in data) onAsked(data.asked);
        else if ("value" in data) finish(() => resolve(data.value));
        else if ("error" in data) finish(() => reject(new Error(data.error)));
        else
          timer = setTimeout(() => {
            worker.terminate();
            reject(new Error(`no answer, ended after ${LIMIT / 1000} s`));
          }, LIMIT);
      };
      worker.postMessage(request);
    });
  }
}
