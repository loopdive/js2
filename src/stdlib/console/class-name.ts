// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#7172) The class name in front of an object's brackets. */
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

/** `text`, which is all there is to write of an object of the class `kind`, behind the names that it does not say. */
export function namedText(name: string | null, tag: string, kind: string, text: string): string {
  const prefix = classPrefix(name, tag, kind);
  return prefix === `${kind} ` ? text : prefix + text;
}

/** What stands before the opening bracket, with a space behind it. `tag` is the object's @@toStringTag, or "". */
export function classPrefix(name: string | null, tag: string, fallback: string, size = ""): string {
  const tagged = tag === "" ? "" : `[${tag}] `;
  if (name === null) return `[${fallback}${size}: null prototype] ${fallback === tag ? "" : tagged}`;
  const at = name.indexOf(tag);
  const next = name.slice(at + tag.length, at + tag.length + 1);
  // A name that starts a word with the tag says the same ("MapView" of a "Map"), "Mapping" does not.
  const saysTag = at >= 0 && (next === "" || next !== next.toLowerCase());
  return `${name}${size} ${saysTag ? "" : tagged}`;
}
