// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * (#10161) EarleyBoyer takes 3,952 in all, Acorn's module 31,000 and TypeScript's scanner, parser and binder 230,000. Lodash, marked and every program that JavaScript code
 * calls run through 2,000,000 without an end once a key may lead to all functions of the language.
 */
const MOST_WITH_KEYS = 300_000;

/** How many calls an analysis still follows; at none it gives up, and what it knows is not all there is. */
export class CallLimit {
  #isShort = false;
  #most: number;

  constructor(
    public left: number,
    /** Whether a key that is not spelled leads from a built-in object to its functions, and not to an unknown value. */
    private readonly followsKeys: boolean,
  ) {
    this.#most = left;
  }

  /** How many it has followed. */
  get taken(): number {
    return this.#most - this.left;
  }

  /** The same, asked where there is such a key: the analysis then has to end soon. */
  followKey(): boolean {
    if (this.followsKeys && !this.#isShort) {
      this.#isShort = true;
      const { taken } = this;
      this.left = Math.min(this.left, MOST_WITH_KEYS);
      this.#most = taken + this.left;
    }
    return this.followsKeys;
  }

  /**
   * (#10710) Whether it is the first analysis, which ends soon if it gets lost. The one after it has no short limit, and
   * would follow what Lodash hands through `Object(value)` for minutes.
   */
  get isThorough(): boolean {
    return this.followsKeys;
  }

  /** What the caller wants is known. Only an audit says so, which never asks `followKey` and so is not run again. */
  end(): void {
    this.left = 0;
  }

  /** Whether another analysis, which does not follow such keys, may reach its end. */
  get endedByKeys(): boolean {
    return this.#isShort && this.left <= 0;
  }
}
