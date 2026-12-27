// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { FixedParts } from "../packed/fixed-parts.js";
import { GrowingWords } from "../packed/growing-words.js";

/** Stands for a change of all memory where the log names a kind. */
const ALL = -1;

/**
 * Which contents each kind of memory has at the point a walk in program order has come to. Two reads of one location see
 * the same value if the memory they read was in the same state at both.
 */
export class MemoryVersions {
  #last = 0;
  #allSince = 0;
  readonly #since = new GrowingWords();
  /** What each change replaced, kind and version in turn, so that `goBack` can undo it. */
  readonly #log = new GrowingWords();

  constructor(private readonly parts: FixedParts) {}

  overwriteAll(): void {
    this.#log.push(ALL);
    this.#log.push(this.#allSince);
    this.#allSince = ++this.#last;
  }

  overwrite(kind: number): void {
    // The parts of a function may name new kinds while it is walked.
    while (this.#since.length <= kind) this.#since.push(0);
    this.#log.push(kind);
    this.#log.push(this.#since.at[kind]!);
    this.#since.at[kind] = ++this.#last;
  }

  /** Adds the state of the memory that `part` reads to `key`. */
  addStates(part: number, key: GrowingWords): void {
    const { reads, readCount, kinds } = this.parts;
    const start = reads.at[part]!;
    const end = start + readCount.at[part]!;
    for (let index = start; index < end; index++) {
      const kind = kinds.at[index]!;
      key.push(Math.max(this.#allSince, kind < this.#since.length ? this.#since.at[kind]! : 0));
    }
  }

  /** The state memory has now, for `goBack`, once for each way that goes on from here. */
  get mark(): number {
    return this.#log.length;
  }

  goBack(mark: number): void {
    for (let entry = this.#log.length - 2; entry >= mark; entry -= 2) {
      const kind = this.#log.at[entry]!;
      const version = this.#log.at[entry + 1]!;
      if (kind === ALL) this.#allSince = version;
      else this.#since.at[kind] = version;
    }
    this.#log.length = mark;
  }
}
