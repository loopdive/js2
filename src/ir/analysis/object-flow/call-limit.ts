// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * (#10161) EarleyBoyer takes 3,952 in all and Acorn's module 31,000. Lodash, marked and every program that JavaScript code
 * calls run through 2,000,000 without an end once a key may lead to all functions of the language.
 */
const MOST_WITH_KEYS = 100_000;

/**
 * (#10283) A single Object.assign in the shipped Node library reached a setter, an Error
 * hook and a descriptor read over many possible prototypes. Counting only calls let the
 * analysis run for over five minutes. This separate ceiling leaves the Lodash flow intact.
 */
const MOST_VISITS = 8_000_000;

/** How many calls an analysis still follows; at none it gives up, and what it knows is not all there is. */
export class CallLimit {
  #isShort = false;
  readonly #exhausted = Symbol();
  #visits = Number.POSITIVE_INFINITY;

  /** A single built-in can read from many possible receivers and prototypes before the next call. */
  visit(): void {
    if (--this.#visits < 0) throw this.#exhausted;
  }

  /** Discard the whole attempt, never a partial union. Later queries of a finished analysis are unrestricted. */
  attempt<T>(analyze: () => T): T | undefined {
    if (!Number.isFinite(this.left)) return analyze();
    this.#visits = MOST_VISITS;
    try {
      return analyze();
    } catch (error) {
      if (error !== this.#exhausted) throw error;
      this.left = 0;
      return undefined;
    } finally {
      this.#visits = Number.POSITIVE_INFINITY;
    }
  }

  constructor(
    public left: number,
    /** Whether a key that is not spelled leads from a built-in object to its functions, and not to an unknown value. */
    private readonly followsKeys: boolean,
  ) {}

  /** The same, asked where there is such a key: the analysis then has to end soon. */
  followKey(): boolean {
    if (this.followsKeys && !this.#isShort) {
      this.#isShort = true;
      this.left = Math.min(this.left, MOST_WITH_KEYS);
    }
    return this.followsKeys;
  }

  /** Whether another analysis, which does not follow such keys, may reach its end. */
  get endedByKeys(): boolean {
    return this.#isShort && this.left <= 0;
  }
}
