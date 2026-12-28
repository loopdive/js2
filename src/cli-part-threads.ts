// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10212) Threads of the command line that compile the parts of a linked program: as many as the machine has
 * processors and memory for.
 */
import { existsSync } from "node:fs";
import { availableParallelism, freemem } from "node:os";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import type { PartJob, PartThreads, ThreadAnswer } from "./ir-option/part-compile.js";

/** What a thread starts with. It answers with one message. */
export interface ThreadStart {
  readonly job: PartJob;
  /** What it opens its library store with. */
  readonly cacheDirectory: string;
}

/** What compiling a part takes: for 320,000 characters 3.2 GB were measured. */
const MEMORY_OF_THREAD = 4e8;
const MEMORY_PER_CHARACTER = 9_000;
/** The recursion of the compiler goes deeper than the megabyte that a thread has by itself. */
const STACK_MEGABYTES = 8;

const memoryFor = ({ part }: PartJob): number =>
  MEMORY_OF_THREAD + MEMORY_PER_CHARACTER * Object.values(part.files).reduce((size, text) => size + text.length, 0);

interface WaitingJob {
  readonly job: PartJob;
  readonly answer: (answer: ThreadAnswer | undefined) => void;
}

class Threads implements PartThreads {
  readonly #waiting: WaitingJob[] = [];
  readonly #working = new Set<Worker>();
  #memory = freemem();
  #whenBegun: (() => void)[] = [];

  constructor(
    readonly file: URL,
    readonly cacheDirectory: string,
  ) {}

  compile(job: PartJob): Promise<ThreadAnswer | undefined> {
    return new Promise((answer) => {
      this.#waiting.push({ job, answer });
      this.#begin();
    });
  }

  begun(): Promise<void> {
    return new Promise((done) => {
      this.#whenBegun.push(done);
      this.#begin();
    });
  }

  stop(): void {
    this.#waiting.length = 0;
    for (const worker of this.#working) void worker.terminate();
  }

  /** Starts what fits beside the threads at work, or one job alone. One processor is for the thread that asks. */
  #begin(): void {
    for (let next = this.#waiting[0]; next; next = this.#waiting[0]) {
      const memory = memoryFor(next.job);
      const isAlone = this.#working.size === 0;
      if (!isAlone && (this.#working.size >= availableParallelism() - 1 || memory > this.#memory)) return;
      this.#waiting.shift();
      this.#start(next, memory);
    }
    for (const done of this.#whenBegun.splice(0)) done();
  }

  #start({ job, answer }: WaitingJob, memory: number): void {
    const worker = new Worker(this.file, {
      workerData: { job, cacheDirectory: this.cacheDirectory } satisfies ThreadStart,
      resourceLimits: { maxOldGenerationSizeMb: (2 * memory) / 2 ** 20, stackSizeMb: STACK_MEGABYTES },
    });
    this.#working.add(worker);
    this.#memory -= memory;
    // A thread that fails, as for want of memory, gives no answer: then the one that asks does the work.
    let given: ThreadAnswer | undefined;
    worker.on("message", (message: ThreadAnswer | undefined) => void (given = message));
    worker.on("error", () => {});
    worker.on("exit", () => {
      this.#working.delete(worker);
      this.#memory += memory;
      answer(given);
      this.#begin();
    });
  }
}

/** Opens threads for the parts of a program, or none where the compiler is not there as a `file` of its own for them. */
export function openPartThreads(
  cacheDirectory: string,
  file = new URL("./part-worker.js", import.meta.url),
): (() => PartThreads) | undefined {
  const isThere = file.protocol === "file:" && existsSync(fileURLToPath(file));
  return isThere && availableParallelism() > 1 ? () => new Threads(file, cacheDirectory) : undefined;
}
