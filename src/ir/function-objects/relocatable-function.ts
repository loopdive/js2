// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9188) A function in a form that does not depend on the program it is part of: the identities of units, bindings and
// allocation sites are numbered by their first use, and a table says what each number stands for. Two programs that
// hold the same function have the same bytes for it. This is what a relocation is in a linker. (#9376) The names,
// ordinals, source places and error messages that shift when the program around a function is edited are numbered as well.

import type { AllocSiteId, IrFuncRef, IrFunction, IrInstrStringConst } from "../core/nodes.js";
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
  /** Places in the source, as JSON: every line added above a function moves all of them. */
  readonly places = new Numbering<string>();

  /** Later bytes over this table may only name what the table has. */
  close(): void {
    this.identities.closed = this.sites.closed = this.places.closed = true;
  }
}

/**
 * The fields that shift with the program. The identities are those of `src/ir/identity.ts`, and the id of a method on
 * a prototype, which holds its file. Known by name: a string of the program may look like one.
 */
const NUMBERED: ReadonlyMap<string, "identity" | "alloc" | "label" | "place"> = new Map([
  ["unitId", "identity"],
  ["parentId", "identity"],
  ["bindingId", "identity"],
  ["classId", "identity"],
  ["prototypeMethod", "identity"],
  ["alloc", "alloc"],
  ["site", "place"],
  ["name", "label"],
  ["ordinal", "label"],
  ["value", "label"],
]);

/** Nearly every instruction names its result type, and a function has a handful of types. */
const FIELDS: FlatFields = { numbered: NUMBERED, repeated: new Set(["resultType"]) };

/**
 * The name of a source function and its place among its siblings, which no stage asks for but to report an error; and
 * (#9555) the message of an error, which no stage reads.
 */
function isLabel(fn: IrFunction, holder: object, key: string): boolean {
  if (holder === fn) return key === "name" || key === "ordinal";
  if (key === "value") return (holder as Partial<IrInstrStringConst>).message === true;
  return key === "name" && "kind" in holder && holder.kind === "func" && (holder as IrFuncRef).binding.kind === "unit";
}

/** The remainder by 3 says which table a number is of: identities, sites, places. */
function numbersIn(fn: IrFunction, { identities, sites, places }: FunctionSymbols): NumberOf {
  // The instructions of one expression share their place.
  const placeNumbers = new Map<object, number>();
  const placeNumber = (place: object): number => {
    let number = placeNumbers.get(place);
    if (number === undefined) placeNumbers.set(place, (number = places.numberOf(JSON.stringify(place))));
    return number;
  };
  return (holder, key, value) => {
    const field = NUMBERED.get(key);
    if (field === "place") return typeof value === "object" && value !== null ? placeNumber(value) * 3 + 2 : undefined;
    if (field === "alloc") return typeof value === "number" ? sites.numberOf(value as AllocSiteId) * 3 + 1 : undefined;
    if (typeof value !== "string" && typeof value !== "number") return undefined;
    return field === "identity" || isLabel(fn, holder, key) ? identities.numberOf(value) * 3 : undefined;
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
export function relocated(bytes: Uint8Array, { identities, sites, places }: FunctionSymbols): unknown {
  // A stage that kept the function has no source locations to restore.
  const restored: unknown[] = [];
  return flatData(bytes, FIELDS, (number) => {
    const index = Math.floor(number / 3);
    if (number % 3 === 0) return identities.values[index];
    if (number % 3 === 1) return sites.values[index];
    return (restored[index] ??= JSON.parse(places.values[index]!, (_, part: unknown) => Object.freeze(part)));
  });
}
