// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10212) Threads of the command line that compile the parts of a linked program: as many as the machine has
 * processors and memory for.
 */
import { existsSync } from "node:fs";
import { availableParallelism, freemem } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import type { ProgramFiles } from "./ir-option/module-graph.js";
import type { OpenPartThreads, PartJob, PartThreads, ThreadAnswer } from "./ir-option/part-compile.js";

/** The directories of the stores that the command line has open. */
export interface CacheDirectories {
  readonly libraries: string;
  readonly functions: string | undefined;
}

/** What a thread starts with. It answers with one message. */
export interface ThreadStart {
  readonly job: PartJob;
  readonly caches: CacheDirectories;
}

/** What compiling a part takes: for 320,000 characters 3.2 GB were measured. */
const MEMORY_OF_THREAD = 4e8;
const MEMORY_PER_CHARACTER = 9_000;
/** The recursion of the compiler goes deeper than the megabyte that a thread has by itself. */
const STACK_MEGABYTES = 8;

const memoryFor = ({ files }: ProgramFiles): number =>
  MEMORY_OF_THREAD + MEMORY_PER_CHARACTER * Object.values(files).reduce((size, text) => size + text.length, 0);

/** Node 20 does not say what a container leaves. */
const freeMemory = (): number => process.availableMemory?.() ?? freemem();

interface WaitingJob {
  readonly job: PartJob;
  readonly answer: (answer: ThreadAnswer | undefined) => void;
}

class Threads implements PartThreads {
  readonly #waiting: WaitingJob[] = [];
  readonly #working = new Set<Worker>();
  #memory: number;
  #whenBegun: (() => void)[] = [];

  constructor(
    readonly file: string,
    readonly caches: CacheDirectories,
    meanwhile: ProgramFiles,
  ) {
    this.#memory = freeMemory() - memoryFor(meanwhile);
  }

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

  /**
   * Starts what fits beside the threads at work. One processor is for the thread that asks. It also gets back what does
   * not fit into the free memory at all.
   */
  #begin(): void {
    for (let next = this.#waiting[0]; next; next = this.#waiting[0]) {
      const memory = memoryFor(next.job.part);
      const fits = memory <= this.#memory;
      if (this.#working.size > 0 && !(fits && this.#working.size < availableParallelism() - 1)) return;
      this.#waiting.shift();
      if (fits) this.#start(next, memory);
      else next.answer(undefined);
    }
    for (const done of this.#whenBegun.splice(0)) done();
  }

  #start({ job, answer }: WaitingJob, memory: number): void {
    let worker: Worker;
    try {
      worker = new Worker(this.file, {
        workerData: { job, caches: this.caches } satisfies ThreadStart,
        // Node takes no notice of the first one where the process has `--max-old-space-size`.
        resourceLimits: { maxOldGenerationSizeMb: (2 * memory) / 2 ** 20, stackSizeMb: STACK_MEGABYTES },
      });
    } catch {
      // The system gives no more threads.
      answer(undefined);
      return;
    }
    this.#working.add(worker);
    this.#memory -= memory;
    // A thread that fails, as for want of memory, gives no answer: then the one that asks does the work.
    let given: ThreadAnswer | undefined;
    worker.on("message", (message: ThreadAnswer) => {
      given = message;
      void worker.terminate();
    });
    worker.on("error", () => {});
    worker.on("exit", () => {
      this.#working.delete(worker);
      this.#memory += memory;
      answer(given);
      this.#begin();
    });
  }
}

/** Opens threads for the parts of a program, or none where the compiler has no file for them `beside` the command line. */
export function openPartThreads(
  caches: CacheDirectories,
  beside = dirname(fileURLToPath(import.meta.url)),
): OpenPartThreads | undefined {
  const file = join(beside, "part-worker.js");
  const has = existsSync(file) && availableParallelism() > 1;
  return has ? (meanwhile) => new Threads(file, caches, meanwhile) : undefined;
}
