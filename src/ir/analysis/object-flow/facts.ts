// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Which code has read what the analysis found out, so that a round walks only the code for which something has changed.

import type { LeadingKey } from "./known.js";

/** Code that is walked as a whole: a statement at the top of the file, or the body of a function in one context. */
export class Walk {
  /** Something that it read has changed since, or it was never walked. */
  isDue = true;
}

/** How far the analysis is. It is done when a round changes nothing. */
export class Growth {
  /** How often something has changed. */
  count = 0;
  /** How many values have arrived at a place that they had not reached. */
  values = 0;
  /** (#10885) The leading keys that every key can be which is not spelled: nobody asks a text for these any more. */
  readonly everywhere = new Set<LeadingKey>();
  /** Which round over the code this is. */
  round = 0;
  /** The code that is walked now. */
  walk?: Walk;

  /** Walks the code. What it changes itself after it has read it makes it due again. */
  during(walk: Walk, run: () => void): void {
    walk.isDue = false;
    this.walk = walk;
    run();
    this.walk = undefined;
  }
}

/** Something that the analysis finds out and that only grows. */
export class Fact {
  /** Most have one reader. */
  #reader?: Walk;
  #others?: Set<Walk>;

  constructor(protected readonly growth: Growth) {}

  /** The code that is walked relies on it. */
  read(): void {
    const { walk } = this.growth;
    if (walk === undefined || walk === this.#reader) return;
    if (this.#reader) (this.#others ??= new Set()).add(walk);
    else this.#reader = walk;
  }

  /** The code that has read it is due, and reads it again. */
  changed(): void {
    this.growth.count++;
    this.invalidate();
  }

  /** Wake readers of a derived result without charging its inputs twice. */
  invalidate(): void {
    if (!this.#reader) return;
    this.#reader.isDue = true;
    this.#reader = undefined;
    for (const walk of this.#others ?? []) walk.isDue = true;
    this.#others = undefined;
  }
}

/** An answer that follows from facts alone. The same code gets it again until one of them can have changed. */
export class Answer<Value> {
  #count?: number;
  #walk?: Walk;
  #value!: Value;

  constructor(private readonly growth: Growth) {}

  get(find: () => Value): Value {
    const { count, walk } = this.growth;
    if (this.#count !== count || this.#walk !== walk) {
      this.#value = find();
      this.#count = count;
      this.#walk = walk;
    }
    return this.#value;
  }
}
