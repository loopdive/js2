// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) A place that holds values, and the count that tells when no place gets a new one any more.
import type { Known, Open, Type } from "./known.js";

/** Counts every value that arrives at a place it had not reached: the analysis is done when a round adds none. */
export class Growth {
  count = 0;
}

/** An open value can be any object that code outside the file has, so it does not list them. */
const isListed = (type: Type): boolean => typeof type === "string" || !type.isHandedOut;

/** A place that holds values. What it can hold only grows. */
export class Cell implements Known {
  readonly types = new Set<Type>();
  open?: Open;
  constructor(private readonly growth = new Growth()) {}

  add(value: Known): void {
    if (!this.open && value.open) {
      this.open = value.open;
      this.growth.count++;
      for (const type of this.types) if (!isListed(type)) this.types.delete(type);
    }
    const before = this.types.size;
    for (const type of value.types) if (!this.open || isListed(type)) this.types.add(type);
    this.growth.count += this.types.size - before;
  }
}
