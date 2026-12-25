// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#7172) `className` of `../class-name.ts` for the ordinary pipeline. */
import { kindOf } from "./built-ins.js";

/** The name of the class of `value`, null for an object without prototype. */
export function className(value: object): string | null {
  if (typeof value === "function") return "Function";
  if (Array.isArray(value)) return "Array";
  if (!(value instanceof Object)) return null;
  // The compiler takes any other use of `constructor` for one that may change a prototype.
  const name: unknown = value.constructor?.name;
  if (typeof name === "string" && name !== "") return name;
  if (value instanceof Error) return String(value.name);
  const kind = kindOf(value);
  return kind === "Arguments" ? "Object" : kind;
}
