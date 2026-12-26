// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The resumable, parallel file loop shared by the census scripts.
 *
 * The parent appends one JSONL row per file to `out` (the only writer, so rows
 * never interleave) and skips files already there. Files go to `jobs` child
 * processes, one at a time each, over stdin; a child answers on fd 3 so that
 * compiler output on stdout cannot corrupt a row. A child first says that it is
 * ready: one that dies before that is a broken script, not a result, and ends
 * the run. A file that exceeds `timeoutMs` is recorded as `timeout` and its
 * child replaced; children are also replaced every `recycleAfter` files to
 * bound memory.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";

const RECYCLE_AFTER = 250;

/** How long a child may take to load its tools. */
const STARTUP_LIMIT_MS = 300_000;

/** How a file was lost: it exceeded the time limit, or its child process died. */
export interface Loss {
  readonly kind: "timeout" | "exited";
  /** The last phase the child named for this file, if it named one. */
  readonly phase?: string;
  /** The signal that ended a child that died. */
  readonly signal?: NodeJS.Signals;
}

/** What a child answers on fd 3: that it is ready, the phase its file has reached, or the file's row. */
type Answer = { readonly ready: true } | { readonly phase: string } | Row;

type Row = { readonly file: string };

export interface PoolOptions {
  readonly files: string;
  readonly out: string;
  readonly jobs: number;
  /** The time limit of a file, or of every file. */
  readonly timeoutMs: number | ((file: string) => number);
  /** The script a child runs, and its arguments; the child must call `childLoop`. */
  readonly child: readonly string[];
  readonly cwd: string;
  /** Files one child serves before it is replaced. */
  readonly recycleAfter?: number;
  /** The row of a lost file. */
  readonly lostRow?: (file: string, loss: Loss) => object;
}

const censusLostRow = (file: string, loss: Loss): object =>
  loss.kind === "timeout"
    ? { file, status: "timeout", error: "census timeout" }
    : { file, status: "threw", error: "child exited" };

export function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300);
}

/** Child side: measure each file named on stdin, answer one JSON row on fd 3. `measure` may name the phases it enters. */
export async function childLoop(
  measure: (file: string, enter: (phase: string) => void) => Promise<object>,
): Promise<void> {
  const sink = (answer: object) => appendFileSync(3, `${JSON.stringify(answer)}\n`);
  sink({ ready: true });
  for await (const file of createInterface({ input: process.stdin })) {
    if (!file) continue;
    try {
      sink(await measure(file, (phase) => sink({ phase })));
    } catch (error) {
      sink({ file, status: "threw", error: errorText(error) });
    }
  }
}

/** The rows of `out`. An interrupted run can leave its last line cut off: that one is no row. */
export function readRows<R extends Row>(out: string): R[] {
  if (!existsSync(out)) return [];
  const lines = readFileSync(out, "utf8").split("\n");
  const last = lines.pop()!;
  const rows = lines.filter((line) => line.trim()).map((line) => JSON.parse(line) as R);
  try {
    if (last.trim()) rows.push(JSON.parse(last) as R);
  } catch {
    console.error(`census: ${out} ends in a cut-off row, which is measured again`);
  }
  return rows;
}

/** Leaves only the rows `keep` accepts in `out`, each on a line of its own, and returns their files. */
export function retainRows<R extends Row>(out: string, keep: (row: R) => boolean = () => true): Set<string> {
  const rows = readRows<R>(out).filter(keep);
  if (existsSync(out)) {
    writeFileSync(`${out}.tmp`, rows.map((row) => `${JSON.stringify(row)}\n`).join(""));
    renameSync(`${out}.tmp`, out);
  }
  return new Set(rows.map(({ file }) => file));
}

/** A child process and the answers it gives. */
class Worker {
  served = 0;
  private readonly child: ChildProcess;
  private readonly answers: AsyncIterator<string>;

  constructor(options: PoolOptions, log: number) {
    this.child = spawn(process.execPath, [...process.execArgv, ...options.child], {
      cwd: options.cwd,
      stdio: ["pipe", "ignore", log, "pipe"],
    });
    // Writing to a dead child fails here; its closed fd 3 reports the loss.
    this.child.stdin!.on("error", () => {});
    this.answers = createInterface({ input: this.child.stdio[3] as Readable })[Symbol.asyncIterator]();
  }

  /** The next answer, or how the child was lost. */
  private async next(limitMs: number): Promise<Answer | Loss> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), limitMs);
    });
    const line = await Promise.race([this.answers.next(), timeout]);
    clearTimeout(timer);
    if (line === "timeout") return { kind: "timeout" };
    if (!line.done) return JSON.parse(line.value) as Answer;
    if (this.child.exitCode === null && this.child.signalCode === null) await once(this.child, "exit");
    return { kind: "exited", signal: this.child.signalCode ?? undefined };
  }

  async started(): Promise<void> {
    const answer = await this.next(STARTUP_LIMIT_MS);
    if (!("ready" in answer)) throw new Error(`the child process did not start: ${JSON.stringify(answer)}`);
  }

  /** The row of `file`, or how it was lost. */
  async measure(file: string, timeoutMs: number): Promise<Row | Loss> {
    this.served += 1;
    this.child.stdin!.write(`${file}\n`);
    const deadline = Date.now() + timeoutMs;
    let phase: string | undefined;
    for (;;) {
      const answer = await this.next(Math.max(0, deadline - Date.now()));
      if ("file" in answer) return answer;
      if ("kind" in answer) return { ...answer, phase };
      if ("phase" in answer) phase = answer.phase;
    }
  }

  stop(): void {
    this.child.kill("SIGKILL");
  }
}

/** Parent side: run every file of `files` not yet in `out`. */
export async function runPool(options: PoolOptions): Promise<void> {
  const { recycleAfter = RECYCLE_AFTER, lostRow = censusLostRow } = options;
  const done = retainRows(options.out);
  const queue = readFileSync(options.files, "utf8")
    .split("\n")
    .filter((file) => file && !done.has(file));
  mkdirSync(dirname(options.out), { recursive: true });
  const log = openSync(`${options.out}.log`, "a");
  const total = queue.length;
  const started = Date.now();
  let finished = 0;
  console.error(`census: ${done.size} done, ${total} to go, ${options.jobs} jobs`);

  const record = (row: object): void => {
    appendFileSync(options.out, `${JSON.stringify(row)}\n`);
    finished += 1;
    if (finished % 100 === 0 || finished === total) {
      const rate = finished / ((Date.now() - started) / 1000);
      const eta = Math.round((total - finished) / rate / 60);
      console.error(`census: ${finished}/${total}, ${rate.toFixed(2)} files/s, eta ${eta} min`);
    }
  };

  const { timeoutMs } = options;
  const timeLimit = typeof timeoutMs === "number" ? () => timeoutMs : timeoutMs;

  const lane = async (): Promise<void> => {
    let worker: Worker | undefined;
    try {
      while (queue.length > 0) {
        if (!worker || worker.served >= recycleAfter) {
          worker?.stop();
          worker = new Worker(options, log);
          await worker.started();
        }
        const file = queue.shift();
        if (file === undefined) break;
        const answer = await worker.measure(file, timeLimit(file));
        if ("file" in answer) record(answer);
        else {
          record(lostRow(file, answer));
          worker.stop();
          worker = undefined;
        }
      }
    } finally {
      worker?.stop();
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, options.jobs) }, lane));
}
