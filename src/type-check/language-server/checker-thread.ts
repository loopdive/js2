// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) Checks files in a thread of its own, so that the server can answer meanwhile, and ends a check whose text is
// out of date: a large file takes seconds, and the next key press makes the result useless.
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { checkTypes, type ProgramCheck } from "../check-types.js";
import type { PackageVersion } from "../declarations.js";
import { FetchedTypes } from "../fetched-types.js";
import { loadProgram, readText } from "../program-files.js";

/** A program and what is known of it; a name in `check` stands for a path in `paths`. */
export interface CheckedProgram {
  readonly entry: string;
  readonly paths: ReadonlyMap<string, string>;
  readonly check: ProgramCheck;
  /** The packages without declarations, which others may have written. */
  readonly undeclared: readonly PackageVersion[];
}

interface Job {
  readonly id: number;
  readonly path: string;
  /** What the editor holds of files, by path with links resolved; it can differ from the disk. */
  readonly open: ReadonlyMap<string, string>;
  /** Not 0 once nobody wants the result. */
  readonly cancelled: Int32Array;
}

interface Done {
  readonly id: number;
  readonly checked?: CheckedProgram;
  readonly error?: string;
}

const ROLE = "js2wasm type checker";

export interface RunningCheck {
  /** Undefined where the check was cancelled. */
  readonly result: Promise<CheckedProgram | undefined>;
  cancel(): void;
}

export class CheckerThread {
  readonly #worker = new Worker(new URL(import.meta.url), { workerData: ROLE });
  readonly #waiting = new Map<number, (done: Done) => void>();
  #ids = 0;

  constructor(onExit: (error: Error) => void) {
    this.#worker.on("message", (done: Done) => {
      this.#waiting.get(done.id)?.(done);
      this.#waiting.delete(done.id);
    });
    this.#worker.on("error", onExit);
  }

  check(path: string, open: ReadonlyMap<string, string>): RunningCheck {
    const id = ++this.#ids;
    const cancelled = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
    const result = new Promise<CheckedProgram | undefined>((resolve, reject) => {
      this.#waiting.set(id, ({ checked, error }) =>
        error === undefined ? resolve(checked) : reject(new Error(error)),
      );
    });
    this.#worker.postMessage({ id, path, open, cancelled } satisfies Job);
    return { result, cancel: () => void Atomics.store(cancelled, 0, 1) };
  }

  async stop(): Promise<void> {
    await this.#worker.terminate();
  }
}

function checkProgram(
  path: string,
  open: ReadonlyMap<string, string>,
  isWanted: () => boolean,
): CheckedProgram | undefined {
  const read = (file: string): string | undefined => open.get(file) ?? readText(file);
  const { program, paths, undeclared } = loadProgram(path, read, new FetchedTypes().folderOf);
  const check = checkTypes(program, isWanted);
  return check && { entry: program.entry, paths, undeclared, check };
}

if (!isMainThread && workerData === ROLE)
  parentPort!.on("message", ({ id, path, open, cancelled }: Job) => {
    const isWanted = (): boolean => Atomics.load(cancelled, 0) === 0;
    try {
      parentPort!.postMessage({ id, checked: isWanted() ? checkProgram(path, open, isWanted) : undefined });
    } catch (error) {
      parentPort!.postMessage({ id, error: (error as Error).message });
    }
  });
