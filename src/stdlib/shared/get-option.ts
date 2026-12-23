// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8843 — reading one option of an options object, as every library of the standard does it (Temporal, Intl).
import { createObject, rangeError, typeError } from "./intrinsics.js";
import { indexOf } from "./lists.js";

/** An object whose properties the specification reads by name. */
export type PropertyBag = Readonly<Record<string, unknown>>;

export function isObject(value: unknown): value is PropertyBag {
  return (typeof value === "object" && value !== null) || typeof value === "function";
}

/** GetOptionsObject. */
export function getOptionsObject(options: unknown): PropertyBag {
  if (options === undefined) return createObject(null);
  if (isObject(options)) return options;
  throw typeError("options must be an object or undefined");
}

/** The option as a string, or undefined. A template literal is ToString, which throws for a Symbol. */
export function getStringOption(options: PropertyBag, property: string): string | undefined {
  const value = options[property];
  return value === undefined ? undefined : `${value}`;
}

/** GetOption of type string, for an option with a fixed list of values and a default. */
export function getOption<Fallback>(
  options: PropertyBag,
  property: string,
  values: readonly string[],
  fallback: Fallback,
): string | Fallback {
  const value = getStringOption(options, property);
  if (value === undefined) return fallback;
  if (indexOf(values, value) < 0) throw rangeError(`${value} is not a valid value for ${property}`);
  return value;
}
