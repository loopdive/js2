// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8943) What the stores into one property of an object leave there, and which of them a later one has replaced.
import type { ts } from "../../../ts-api.js";
import type { Copy } from "./copies.js";
import { join, type Known } from "./known.js";
import { Cell, type Growth } from "./cell.js";
import { isAfter, type Moment, type Time } from "./start-order.js";

/** Where a store stands. Without a `moment` it can run at any time, more than once or not at all. */
export interface StoreAt {
  readonly target?: ts.Node;
  /** The copy whose code it is. */
  readonly copy?: Copy;
  readonly moment?: Moment;
  /** The property comes with the object. */
  readonly isFirst?: boolean;
}

interface Store extends StoreAt {
  readonly value: Cell;
  /** Once a store turns out to go into several objects, it stays uncertain. */
  isCertain: boolean;
}

export class Property {
  /** Everything that is ever stored. */
  readonly all: Cell;
  readonly #uncertain: Cell;
  readonly #certain: Store[] = [];

  constructor(private readonly growth: Growth) {
    this.all = new Cell(growth);
    this.#uncertain = new Cell(growth);
  }

  add(value: Known, at: StoreAt): void {
    this.all.add(value);
    const isCertain = at.moment !== undefined || at.isFirst === true;
    let store = this.#certain.find(
      (each) => each.target === at.target && each.copy === at.copy && each.isFirst === at.isFirst,
    );
    if (!store && isCertain) {
      store = { ...at, value: new Cell(this.growth), isCertain };
      this.#certain.push(store);
    }
    if (store) {
      if (store.isCertain && !isCertain) this.growth.count++;
      store.isCertain &&= isCertain;
      store.value.add(value);
    } else this.#uncertain.add(value);
  }

  /** What a read at `time` can give, and whether a store has certainly run by then. */
  at(time: Time): { readonly value: Known; readonly isThere: boolean } {
    const isBefore = ({ moment }: Store, when: Time): boolean => !moment || isAfter(when, moment);
    const done = this.#certain.filter((each) => each.isCertain && isBefore(each, time));
    const [first, ...later] = done;
    if (!first) return { value: this.all, isThere: false };
    const last = later.reduce((before, each) => (each.moment && isBefore(before, each.moment) ? each : before), first);
    const left = this.#certain.filter(
      (each) => each === last || !(each.isCertain && last.moment && isBefore(each, last.moment)),
    );
    return { value: join(this.#uncertain, ...left.map(({ value }) => value)), isThere: true };
  }
}
