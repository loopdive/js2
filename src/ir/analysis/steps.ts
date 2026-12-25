// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9541) What an analysis that repeats its steps shares with every other one: a step is due again as soon as something
// that it has read changes, and only then. Nobody declares what a step rests on, as reading a fact records it.

/** Something that a step can read, and that can change. */
export class Fact<S extends {}> {
  /** A step reads the same fact many times in a row, and most facts have one reader. */
  #latest?: S;
  #earlier?: Set<S>;

  readBy(reader: S): void {
    if (this.#latest === reader) return;
    if (this.#latest !== undefined) (this.#earlier ??= new Set()).add(this.#latest);
    this.#latest = reader;
  }

  /** Each reader reads again when it runs again. */
  forgetReaders(): readonly S[] {
    if (this.#latest === undefined) return [];
    const readers = [...(this.#earlier ?? []), this.#latest];
    this.#latest = this.#earlier = undefined;
    return readers;
  }
}

export class Steps<S extends {}> {
  #running?: S;

  /** `isDue` gets each step that has to run again, which can be the one that runs. */
  constructor(private readonly isDue: (step: S) => void) {}

  get running(): S | undefined {
    return this.#running;
  }

  run<T>(step: S, walk: () => T): T {
    const outer = this.#running;
    this.#running = step;
    try {
      return walk();
    } finally {
      this.#running = outer;
    }
  }

  read(fact: Fact<S>): void {
    if (this.#running !== undefined) fact.readBy(this.#running);
  }

  changed(fact: Fact<S>): void {
    for (const reader of fact.forgetReaders()) this.isDue(reader);
  }
}
