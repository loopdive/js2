// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** So many things at once, and so many more each second. */
export class Allowance {
  readonly #most: number;
  readonly #perSecond: number;
  #left: number;
  #second = 0;

  constructor(most: number, perSecond: number) {
    this.#most = most;
    this.#perSecond = perSecond;
    this.#left = most;
  }

  take(): boolean {
    const second = Math.floor(Date.now() / 1000);
    if (second !== this.#second) {
      const passed = Math.max(second - this.#second, 1);
      this.#second = second;
      this.#left = Math.min(this.#left + passed * this.#perSecond, this.#most);
    }
    if (this.#left < 1) return false;
    this.#left--;
    return true;
  }
}
