// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// What a walk over a function knows of each slot at one place (#11093).
//
// A walk copies its state at every branch and compares the copies where the ways join. A function can have thousands
// of slots and of branches, and a branch writes few of them. So copies share the parts that none of them has written,
// and a join looks only at the parts that differ.

const PART_BITS = 5;
const PART_SIZE = 1 << PART_BITS;

interface StatePart<T> {
  /** The `#owner` of the one state that may write this part in place. */
  readonly owner?: object;
  readonly values: T[];
}

export class SlotState<T> {
  #owner = {};

  private constructor(private readonly parts: StatePart<T>[]) {}

  static filled<T>(slotCount: number, value: T): SlotState<T> {
    const part = { values: new Array<T>(Math.min(slotCount, PART_SIZE)).fill(value) };
    return new SlotState(new Array<StatePart<T>>(Math.ceil(slotCount / PART_SIZE)).fill(part));
  }

  at(slot: number): T {
    return this.parts[slot >> PART_BITS]!.values[slot % PART_SIZE]!;
  }

  set(slot: number, value: T): void {
    let part = this.parts[slot >> PART_BITS]!;
    if (part.owner !== this.#owner)
      this.parts[slot >> PART_BITS] = part = { owner: this.#owner, values: [...part.values] };
    part.values[slot % PART_SIZE] = value;
  }

  /** A copy. From now on neither of the two writes a part that the other one sees. */
  fork(): SlotState<T> {
    this.#owner = {};
    return new SlotState([...this.parts]);
  }

  /** The state where this way and `others` meet. `join` gives the value of a slot that differs between them. */
  joined(others: readonly SlotState<T>[], join: (values: readonly T[]) => T): SlotState<T> {
    if (others.length === 0) return this;
    const ways = [this, ...others];
    const result = this.fork();
    for (let index = 0; index < this.parts.length; index++) {
      const { values } = this.parts[index]!;
      if (others.every(({ parts }) => parts[index]!.values === values)) continue;
      const first = index * PART_SIZE;
      for (let offset = 0; offset < values.length; offset++)
        if (others.some((other) => other.at(first + offset) !== values[offset]))
          result.set(first + offset, join(ways.map((way) => way.at(first + offset))));
    }
    return result;
  }
}
