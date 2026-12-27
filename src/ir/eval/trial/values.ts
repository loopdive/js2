// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The values of a trial run (`trial-run.ts`): those of JavaScript as far as a text may be made of them. */
import { ts } from "../../../ts-api.js";
import type { Scope } from "./scope.js";

/** What the run cannot tell. */
export const UNKNOWN: unique symbol = Symbol("unknown");
export type Unknown = typeof UNKNOWN;

export type Primitive = string | number | bigint | boolean | null | undefined;
export type Value = Primitive | Unknown | List | Obj | Regex | Fn | BuiltIn | Bound;

/** The name of a member; the well-known symbols are those of the compiler itself. */
export type Key = string | symbol;

/** An array. */
export class List {
  constructor(readonly elements: Value[]) {}
}

/** An object, or the members of a function. */
export class Obj {
  readonly members = new Map<Key, Value>();

  /** `maker`: the function whose `new` made it. */
  constructor(readonly maker?: Fn) {}

  /** The members whose keys are strings. */
  named(): [string, Value][] {
    return [...this.members].flatMap(([key, value]) => (typeof key === "string" ? [[key, value]] : []));
  }
}

/** The RegExp of the literal `text`. */
export class Regex {
  constructor(readonly text: string) {}
}

/** A function of the source. */
export class Fn extends Obj {
  constructor(
    readonly node: ts.FunctionLikeDeclaration,
    readonly scope: Scope,
    readonly receiver?: Value,
  ) {
    super();
  }
}

/** A function or namespace of the realm, by its path: `String.fromCharCode`. */
export class BuiltIn {
  constructor(readonly path: string) {}
}

/** What `bind` makes of `target`. */
export class Bound {
  constructor(
    readonly target: Value,
    readonly receiver: Value,
    readonly args: readonly Value[],
  ) {}
}

export const isPrimitive = (value: Value): value is Primitive =>
  value === null || (typeof value !== "object" && value !== UNKNOWN);

/** ToBoolean; undefined where it is not known. */
export const truth = (value: Value): boolean | undefined =>
  value === UNKNOWN ? undefined : !isPrimitive(value) || Boolean(value);

export const typeName = (value: Value): string | Unknown => {
  if (value === UNKNOWN) return UNKNOWN;
  if (value instanceof Fn || value instanceof Bound) return "function";
  if (value instanceof BuiltIn) return /^(?:Math|JSON|Reflect)$/.test(value.path) ? "object" : "function";
  return isPrimitive(value) && value !== null ? typeof value : "object";
};
