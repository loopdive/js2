// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8944) The list of what the built-in objects have, against the engine that runs the test.
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { engineIterator, engineProperty, isEngineFunction } from "../src/ir/analysis/object-flow/engine-properties.js";

const ENGINE = runInNewContext("globalThis") as object;

const kindOf = ({ get, value }: PropertyDescriptor): string =>
  get ? "get" : typeof value === "function" ? "object" : typeof value;

/** Compares `object` with the list, down to the objects it holds, and gives the paths that differ. */
function differences(path: string, object: object, seen = new Set<object>()): string[] {
  if (seen.has(object)) return [];
  seen.add(object);
  const found = isEngineFunction(path) === (typeof object === "function") ? [] : [`${path} is a function or not`];
  for (const [name, property] of Object.entries(Object.getOwnPropertyDescriptors(object))) {
    if (name === "constructor") continue;
    const at = path ? `${path}.${name}` : name;
    const listed = engineProperty(path, name);
    // Nothing is claimed of a global name that the list lacks.
    if (listed === undefined) found.push(...(path ? [`${at} is missing`] : []));
    else if (listed !== kindOf(property)) found.push(`${at} is ${kindOf(property)}, not ${listed}`);
    else if (listed === "object" && name !== "globalThis") found.push(...differences(at, property.value, seen));
  }
  const iterate = (object as { [Symbol.iterator]?: unknown })[Symbol.iterator];
  const iterator = engineIterator(path);
  if (iterator && (object as Record<string, unknown>)[iterator] !== iterate) found.push(`${path} iterates otherwise`);
  return found;
}

describe("#8944 — object flow in the compiler", () => {
  it("lists what the engine has", () => {
    expect(differences("", ENGINE)).toEqual([]);
  });
});
