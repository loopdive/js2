// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9664) What `%j` writes for values with structs in them, which `JSON.stringify` cannot read. */
import { enumerableKeys, type Reader, slotOf } from "./built-ins.js";
import { isObject, showsStructs, viewed } from "./structs.js";

/** The readers of the primitive value that `JSON.stringify` takes out of an object. */
const PRIMITIVES = [
  Number.prototype.valueOf,
  String.prototype.valueOf,
  Boolean.prototype.valueOf,
  BigInt.prototype.valueOf,
] as readonly Function[] as readonly Reader[];

/** What `JSON.stringify` gives for `value`, `around` which it stands. */
export function jsonText(value: unknown, around: readonly unknown[] = []): string | undefined {
  if (!showsStructs() || !isObject(value)) return JSON.stringify(value);
  const shown = viewed(value);
  if (typeof (shown as { toJSON?: unknown }).toJSON === "function") {
    // The compiler makes no struct of such an object, nor of what stands around it, where it sees a format with `%j`.
    if (shown === value) return JSON.stringify(value);
    throw new Error("%j of an object with toJSON is not supported in a format that the program does not spell");
  }
  for (const read of PRIMITIVES) if (slotOf(read, shown) !== undefined) return JSON.stringify(shown);
  if (around.includes(value)) throw new TypeError("circular structure");
  const within = [...around, value];
  const texts: string[] = [];
  if (Array.isArray(shown)) {
    for (let i = 0; i < shown.length; i++) texts.push(jsonText(shown[i], within) ?? "null");
    return `[${texts.join()}]`;
  }
  for (const key of enumerableKeys(shown)) {
    const text = jsonText((shown as Record<string, unknown>)[key], within);
    if (text !== undefined) texts.push(`${JSON.stringify(key)}:${text}`);
  }
  return `{${texts.join()}}`;
}
