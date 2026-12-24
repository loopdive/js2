// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#7172) The name of an object's class. */
import { getOwnPropertyDescriptor, getPrototypeOf, isInstance } from "./built-ins.js";

/** The name of the class of `value`, null for an object without prototype. */
export function className(value: object): string | null {
  for (let object: object | null = value; object !== null; object = getPrototypeOf(object)) {
    // A program that does not name `Function` holds its prototype without `constructor`.
    if (object === Function.prototype) return "Function";
    const maker = getOwnPropertyDescriptor(object, "constructor")?.value;
    if (typeof maker === "function" && maker.name !== "" && isInstance(value, maker)) return String(maker.name);
  }
  const prototype = getPrototypeOf(value);
  if (prototype === null) return null;
  const name = className(prototype);
  return `${typeof value === "function" ? "Function" : "Object"} <${name ?? "[Object: null prototype] {}"}>`;
}
