// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9188) A function in a form that does not depend on the program it is part of: the identities of units, bindings and
// allocation sites are numbered by their first use, and a table says what each number stands for. Two programs that
// hold the same function have the same text for it. This is what a relocation is in a linker. (#9376) The names,
// ordinals and source places that shift when the program around a function is edited are numbered as well.

import type { AllocSiteId, IrFuncRef, IrFunction } from "../core/nodes.js";

class NotRelocatable extends Error {}

class Numbering<T> {
  readonly values: T[] = [];
  readonly #numbers = new Map<T, number>();
  closed = false;

  numberOf(value: T): number {
    let number = this.#numbers.get(value);
    if (number === undefined) {
      if (this.closed) throw new NotRelocatable("a symbol its table lacks");
      number = this.values.push(value) - 1;
      this.#numbers.set(value, number);
    }
    return number;
  }
}

/** What the numbers of a text stand for. */
export class FunctionSymbols {
  readonly identities = new Numbering<string | number>();
  readonly sites = new Numbering<AllocSiteId>();
  /** Places in the source, as JSON: every line added above a function moves all of them. */
  readonly places = new Numbering<string>();

  /** A later text over this table may only name what the table has. */
  close(): void {
    this.identities.closed = this.sites.closed = this.places.closed = true;
  }
}

/**
 * The fields that hold an identity: those of `src/ir/identity.ts`, and the source place that names a method on a
 * prototype. Known by name: a string of the program may look like one.
 */
const IDENTITY_FIELDS = new Set(["unitId", "parentId", "bindingId", "classId", "prototypeMethod"]);

/** The name of a source function and its place among its siblings. No stage asks for them but to report an error. */
function isLabel(fn: IrFunction, holder: object, key: string): boolean {
  if (holder === fn) return key === "name" || key === "ordinal";
  return key === "name" && "kind" in holder && holder.kind === "func" && (holder as IrFuncRef).binding.kind === "unit";
}

const NUMBER = new DataView(new ArrayBuffer(8));

/** The bits, because `0 / 0` folded on one processor is another NaN than on the next, and the encoder writes either. */
function bitsOf(value: number): string {
  NUMBER.setFloat64(0, value);
  return NUMBER.getBigUint64(0).toString(16);
}

function numberOf(bits: string): number {
  NUMBER.setBigUint64(0, BigInt(`0x${bits}`));
  return NUMBER.getFloat64(0);
}

/** What JSON cannot say is a string of `$` and a letter; an ordinary string that starts with `$` gets a second one. */
function spelled(key: string, value: unknown): unknown {
  switch (typeof value) {
    case "string":
      return value.startsWith("$") ? `$${value}` : value;
    case "boolean":
      return value;
    case "number":
      return Number.isFinite(value) && !Object.is(value, -0) ? value : `$f${bitsOf(value)}`;
    case "bigint":
      return `$n${value}`;
    case "undefined":
      return "$u";
    case "object": {
      if (value === null || Array.isArray(value)) return value;
      const prototype: unknown = Object.getPrototypeOf(value);
      // A class shape has a symbol for a key and may refer to itself; a map has no spelling here.
      if (prototype === Object.prototype && Object.getOwnPropertySymbols(value).length === 0) return value;
    }
  }
  throw new NotRelocatable(`${key} is no plain data`);
}

/** Undefined for a function that holds something no text can say. */
export function relocatableText(fn: IrFunction, { identities, sites, places }: FunctionSymbols): string | undefined {
  try {
    return JSON.stringify(fn, function (this: object, key, value: unknown) {
      const isScalar = typeof value === "string" || typeof value === "number";
      if (isScalar && (IDENTITY_FIELDS.has(key) || isLabel(fn, this, key))) return `$i${identities.numberOf(value)}`;
      if (key === "alloc" && typeof value === "number") return `$a${sites.numberOf(value as AllocSiteId)}`;
      if (key === "site" && typeof value === "object") return `$p${places.numberOf(JSON.stringify(value))}`;
      return spelled(key, value);
    });
  } catch (error) {
    if (error instanceof NotRelocatable) return undefined;
    throw error;
  }
}

/** The function `text` says, in the program `symbols` is of. Frozen from the leaves up, so that sealing needs no copy. */
export function relocated(text: string, { identities, sites, places }: FunctionSymbols): IrFunction {
  // The instructions of one expression share their place.
  const placeAt = places.values.map((place) => JSON.parse(place, (_, part: unknown) => Object.freeze(part)) as unknown);
  const meaning = (word: string): unknown => {
    const rest = word.slice(2);
    switch (word[1]) {
      case "$":
        return word.slice(1);
      case "i":
        return identities.values[Number(rest)];
      case "a":
        return sites.values[Number(rest)];
      case "p":
        return placeAt[Number(rest)];
      case "f":
        return numberOf(rest);
      case "n":
        return BigInt(rest);
      default:
        return undefined;
    }
  };
  // Nearly every instruction names its result type, and a function has a handful of types.
  const types = new Map<string, unknown>();
  const typeOf = (value: object): unknown => {
    const word = JSON.stringify(value);
    if (!types.has(word)) types.set(word, settled(value));
    return types.get(word);
  };
  const settled = <T extends object>(value: T): T => {
    const holder = value as Record<string, unknown>;
    for (const key in holder) {
      const part = holder[key];
      if (typeof part === "string") {
        if (part.startsWith("$")) holder[key] = meaning(part);
      } else if (typeof part === "object" && part !== null)
        holder[key] = key === "resultType" ? typeOf(part) : settled(part);
    }
    return Object.freeze(value);
  };
  return settled(JSON.parse(text) as IrFunction);
}
