// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#7172) A function or class in brackets: `[Function: f]`, `[class A extends B]`. */
import { BUILT_IN_CLASSES, getOwnPropertyDescriptor, getPrototypeOf, hasOwn } from "./built-ins.js";

/**
 * A class has a `prototype` that nothing can replace. So have the built-in constructors, which are functions to node;
 * their names tell them apart, as asking the realm for each would make every program hold them all.
 */
const isClass = (value: Function): boolean =>
  getOwnPropertyDescriptor(value, "prototype")?.writable === false && !BUILT_IN_CLASSES.includes(value.name);

export function functionText(value: Function, name: string | null, tag: string): string {
  const tagged = tag === "" || tag === name ? "" : ` [${tag}]`;
  if (isClass(value)) {
    const own = (hasOwn.call(value, "name") && value.name) || "(anonymous)";
    const parent = name === null ? "[null prototype]" : getPrototypeOf(value).name;
    const kind = name === null || name === "Function" ? "" : ` [${name}]`;
    return `[class ${own}${kind}${tagged}${parent ? ` extends ${parent}` : ""}]`;
  }
  // The tag of a generator or async function is the name of its kind.
  const kind = tag.endsWith("Function") ? tag : "Function";
  const own = value.name === "" ? " (anonymous)" : `: ${value.name}`;
  const maker = name === null || name === kind ? "" : ` ${name}`;
  return `[${kind}${name === null ? " (null prototype)" : ""}${own}]${maker}${tagged}`;
}
