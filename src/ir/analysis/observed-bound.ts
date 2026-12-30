// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) One fresh decimal bound in a command. Carrying the literal or
// asking whether it is an exact integer needs no particular value. Reading
// its value, including either end of its integer range, does.
import type { IrConst } from "../core/nodes.js";

export type Bound = Extract<IrConst, { kind: "f64" }>;

class Observation {
  readonly plain: Bound;
  readonly key: string;
  readonly tables = new Set<ReadonlyMap<string, number>>();
  readonly range: { readonly min: number; readonly max: number };
  required = false;

  constructor(readonly literal: Bound) {
    this.plain = { kind: "f64", value: literal.value };
    this.key = JSON.stringify(this.plain);
    const read = () => {
      this.required = true;
      return this.plain.value;
    };
    this.range = {
      get min() {
        return read();
      },
      get max() {
        return read();
      },
    };
    Object.defineProperty(literal, "value", { get: read });
  }

  // The number of a fixed part depends on equality with other constants.
  // Remember values which would create a new equality in a relevant table.
  excluded(): number[] {
    const values = new Set<number>();
    for (const table of this.tables) {
      for (const key of table.keys()) {
        const match = /^\{"kind":"f64","value":([1-9][0-9]*)\}$/.exec(key);
        if (match && key !== this.key) values.add(Number(match[1]));
      }
    }
    return [...values];
  }
}

export let observedBound: Observation | undefined;

export function observingBound<T>(literal: Bound | undefined, run: () => T) {
  if (
    !literal ||
    observedBound ||
    !Number.isInteger(literal.value) ||
    literal.value <= 0 ||
    literal.value > 0x7fff_ffff ||
    !Object.getOwnPropertyDescriptor(literal, "value")?.configurable
  )
    return { result: run() };
  const tracked = (observedBound = new Observation(literal));
  try {
    const result = run();
    if (tracked.required || !tracked.tables.size) return { result };
    return { result, bound: { literal, excluded: tracked.excluded() } };
  } finally {
    observedBound = undefined;
    Object.defineProperty(literal, "value", { value: tracked.plain.value, writable: true });
  }
}
