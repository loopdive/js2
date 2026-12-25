// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9541) What the rounds over a file find out. All of it only grows, and all of it knows which walks have read it, so
// that a round leaves out a walk that would find nothing new.
import { Fact, Steps } from "../steps.js";
import { type Known, type Open, type Type, wider } from "./known.js";

/** Counts every value that arrives at a place it had not reached: the analysis is done when a round adds none. */
export class Growth {
  count = 0;
  /** Which round over the code this is. */
  round = 0;
  /** The walks that would find nothing new. */
  readonly #settled = new Set<object>();
  readonly steps = new Steps<object>((step) => this.#settled.delete(step));

  /** Walks the code that `step` stands for, unless nothing has changed that it read when it was walked last. */
  walk(step: object, run: () => void): void {
    if (this.#settled.has(step)) return;
    this.#settled.add(step);
    this.steps.run(step, run);
  }
}

/** Of values that no later round sees. */
const PASSING = new Growth();

/**
 * An open value can be any object that code outside the file has, so it does not list them. A walk need not run again
 * where an object is handed out: it would list less than it did.
 */
const isListed = (type: Type): boolean => typeof type === "string" || !type.isHandedOut;

/** A place that holds values. What it can hold only grows. */
export class Cell extends Fact<object> implements Known {
  readonly #types = new Set<Type>();
  #open?: Open;
  constructor(private readonly growth = PASSING) {
    super();
  }

  get types(): ReadonlySet<Type> {
    this.growth.steps.read(this);
    return this.#types;
  }

  get open(): Open | undefined {
    this.growth.steps.read(this);
    return this.#open;
  }

  add(value: Known): void {
    const { types, open } = value;
    const { count } = this.growth;
    const widest = wider(this.#open, open);
    if (widest !== this.#open) {
      this.#open = widest;
      this.growth.count++;
      for (const type of this.#types) if (!isListed(type)) this.#types.delete(type);
    }
    const before = this.#types.size;
    for (const type of types) if (!this.#open || isListed(type)) this.#types.add(type);
    this.growth.count += this.#types.size - before;
    if (this.growth.count !== count) this.growth.steps.changed(this);
  }
}

/** One fact that is no value of the file. Whether it counts as growth is for the one that finds it to say. */
export class Found<T> extends Fact<object> {
  constructor(
    private readonly growth: Growth,
    private now: T,
  ) {
    super();
  }

  /** The same for one that does not mind a later change. */
  get valueForNow(): T {
    return this.now;
  }

  get value(): T {
    this.growth.steps.read(this);
    return this.now;
  }

  set value(value: T) {
    if (this.now === value) return;
    this.now = value;
    this.growth.steps.changed(this);
  }
}

/** What is there for a key stays there. Whoever asks for one does not mind what comes under another. */
export class FoundMap<K, V> extends Fact<object> {
  readonly #entries = new Map<K, V>();
  /** The keys that were asked for before anything was there. */
  readonly #missed = new Map<K, Fact<object>>();
  constructor(private readonly growth: Growth) {
    super();
  }

  get entries(): ReadonlyMap<K, V> {
    this.growth.steps.read(this);
    return this.#entries;
  }

  get(key: K): V | undefined {
    const value = this.#entries.get(key);
    if (value === undefined && this.growth.steps.running) {
      if (!this.#missed.has(key)) this.#missed.set(key, new Fact());
      this.growth.steps.read(this.#missed.get(key)!);
    }
    return value;
  }

  /** What is there for `key`, which `make` gives where nothing is. */
  at(key: K, make: () => V): V {
    const known = this.#entries.get(key);
    if (known !== undefined) return known;
    const made = make();
    this.#entries.set(key, made);
    this.growth.steps.changed(this);
    const missed = this.#missed.get(key);
    if (missed) this.growth.steps.changed(missed);
    return made;
  }
}

export class FoundSet<T> {
  readonly #items: FoundMap<T, true>;
  constructor(growth: Growth) {
    this.#items = new FoundMap(growth);
  }

  get items(): Iterable<T> {
    return this.#items.entries.keys();
  }

  has(item: T): boolean {
    return this.#items.get(item) === true;
  }

  /** Gives whether that is new. */
  add(item: T): boolean {
    let isNew = false;
    this.#items.at(item, () => (isNew = true));
    return isNew;
  }
}
