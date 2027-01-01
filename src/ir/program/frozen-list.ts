// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** What a reader needs of a list, so a frozen array is one too. Only an array counts a negative index from its end. */
export interface ListOf<T> extends Iterable<T> {
  readonly length: number;
  at(index: number): T | undefined;
}

/**
 * A list that cannot change and is no array: prepared data may hold it. What it gives is made of private `parts`, which
 * have to be frozen like other prepared data.
 */
export abstract class FrozenList<T> implements ListOf<T> {
  readonly #parts: readonly unknown[];

  constructor(
    readonly length: number,
    parts: readonly unknown[] = [],
  ) {
    this.#parts = parts;
  }

  /** The parts of a genuine one, undefined for any other object. */
  static partsOf(value: object): readonly unknown[] | undefined {
    return #parts in value && Object.isFrozen(value) ? value.#parts : undefined;
  }

  /** All that two equal ones have in common: the parts, or the values of one that has none. */
  static contentsOf(this: void, value: object): readonly unknown[] | undefined {
    const parts = FrozenList.partsOf(value);
    return parts?.length === 0 ? [...(value as FrozenList<unknown>)] : parts;
  }

  abstract at(index: number): T | undefined;

  *[Symbol.iterator](): Generator<T> {
    for (let index = 0; index < this.length; index++) yield this.at(index)!;
  }
}

/** Numbers from 0, in as few bytes each as the largest one needs. An element of a frozen array takes eight. */
export class NumberColumn extends FrozenList<number> {
  readonly #numbers: Uint8Array | Uint16Array | Uint32Array;

  constructor(numbers: Int32Array) {
    super(numbers.length);
    const largest = numbers.reduce((most, number) => Math.max(most, number), 0);
    this.#numbers = new (largest < 2 ** 8 ? Uint8Array : largest < 2 ** 16 ? Uint16Array : Uint32Array)(numbers);
    Object.freeze(this);
  }

  at(index: number): number | undefined {
    return this.#numbers[index];
  }
}
