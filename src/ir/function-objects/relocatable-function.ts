// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9188) A function in a form that does not depend on the program it is part of: the identities of units, bindings and
// allocation sites are numbered by their first use, and a table says what each number stands for. Two programs that
// hold the same function have the same bytes for it. This is what a relocation is in a linker. (#9376) The names,
// ordinals and source places that shift when the program around a function is edited are numbered as well.

import type { AllocSiteId, IrFuncRef, IrFunction } from "../core/nodes.js";
import { type FlatFields, flatBytes, flatData, NotFlat, type NumberOf } from "./flat-data.js";

class Numbering<T> {
  readonly values: T[] = [];
  readonly #numbers = new Map<T, number>();
  closed = false;

  numberOf(value: T): number {
    let number = this.#numbers.get(value);
    if (number === undefined) {
      if (this.closed) throw new NotFlat("a symbol its table lacks");
      number = this.values.push(value) - 1;
      this.#numbers.set(value, number);
    }
    return number;
  }
}

/** What the numbers in the bytes stand for. */
export class FunctionSymbols {
  readonly identities = new Numbering<string | number>();
  readonly sites = new Numbering<AllocSiteId>();

  /** Later bytes over this table may only name what the table has. */
  close(): void {
    this.identities.closed = this.sites.closed = true;
  }
}

/**
 * The fields that shift with the program. The identities are those of `src/ir/identity.ts`, and the source place that
 * names a method on a prototype. Known by name: a string of the program may look like one.
 */
const NUMBERED: ReadonlyMap<string, "identity" | "site" | "label"> = new Map([
  ["unitId", "identity"],
  ["parentId", "identity"],
  ["bindingId", "identity"],
  ["classId", "identity"],
  ["prototypeMethod", "identity"],
  ["alloc", "site"],
  ["name", "label"],
  ["ordinal", "label"],
]);

/** Nearly every instruction names its result type, and a function has a handful of types. */
const FIELDS: FlatFields = { numbered: NUMBERED, repeated: new Set(["resultType"]) };

/** The name of a source function and its place among its siblings. No stage asks for them but to report an error. */
function isLabel(fn: IrFunction, holder: object, key: string): boolean {
  if (holder === fn) return key === "name" || key === "ordinal";
  return key === "name" && "kind" in holder && holder.kind === "func" && (holder as IrFuncRef).binding.kind === "unit";
}

/** An even number is one of the identities, an odd one of the sites. */
function numbersIn(fn: IrFunction, { identities, sites }: FunctionSymbols): NumberOf {
  return (holder, key, value) => {
    if (typeof value !== "string" && typeof value !== "number") return undefined;
    const field = NUMBERED.get(key);
    if (field === "site") return typeof value === "number" ? sites.numberOf(value as AllocSiteId) * 2 + 1 : undefined;
    return field === "identity" || isLabel(fn, holder, key) ? identities.numberOf(value) * 2 : undefined;
  };
}

/** The bytes of `data`, plain data around `fn`. Undefined where it holds something no bytes can say. */
export function relocatableBytes(data: unknown, fn: IrFunction, symbols: FunctionSymbols): Uint8Array | undefined {
  try {
    return flatBytes(data, FIELDS, numbersIn(fn, symbols));
  } catch (error) {
    if (error instanceof NotFlat) return undefined;
    throw error;
  }
}

/** What `bytes` say in the program `symbols` is of. Undefined for damaged bytes. */
export function relocated(bytes: Uint8Array, { identities, sites }: FunctionSymbols): unknown {
  return flatData(bytes, FIELDS, (number) => (number & 1 ? sites : identities).values[number >> 1]);
}
