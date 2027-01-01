// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** (#9853) A list of 32-bit numbers. Who reads many of them takes `at`, which `push` may replace. */
export class GrowingWords {
  at = new Int32Array(64);
  length = 0;

  /** Answers where `word` stands. */
  push(word: number): number {
    if (this.length === this.at.length) this.#grow();
    this.at[this.length] = word;
    return this.length++;
  }

  /** The words so far, until the next `push`. */
  get words(): Int32Array {
    return this.at.subarray(0, this.length);
  }

  #grow(): void {
    const larger = new Int32Array(this.length * 2);
    larger.set(this.at);
    this.at = larger;
  }
}
