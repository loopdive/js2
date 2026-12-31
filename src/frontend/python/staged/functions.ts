// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How the arguments of a call reach the parameters. */
import type { Node } from "../syntax.js";
import { dictOf } from "./dicts.js";
import { raise } from "./errors.js";
import { type Arguments, Cells, type FunctionObject, tuple } from "./values.js";

export function bindArguments(fn: FunctionObject, args: Arguments, at: Node): Cells {
  const { qualifiedName: name, parameters } = fn;
  const defaults = fn.defaultsFor();
  const cells: Cells = new Cells();
  const keywords = new Map(args.keywords);
  let next = 0;
  const missing: string[] = [];
  const missingNamed: string[] = [];
  for (const { name: parameter, rest, only } of parameters) {
    if (rest === "*") {
      cells.set(parameter, tuple(args.values.slice(next)));
      next = args.values.length;
    } else if (rest === "**") {
      cells.set(parameter, dictOf(keywords));
      keywords.clear();
    } else {
      const hasPlace = only !== "keyword" && next < args.values.length;
      const named = only === "position" ? undefined : keywords.get(parameter);
      if (hasPlace && named) raise("TypeError", `${name}() got multiple values for argument '${parameter}'`, at);
      const given = hasPlace ? args.values[next++] : named;
      if (named) keywords.delete(parameter);
      const value = given ?? defaults.get(parameter);
      if (value) cells.set(parameter, value);
      else (only === "keyword" ? missingNamed : missing).push(`'${parameter}'`);
    }
  }
  const placed = parameters.filter(({ name: parameter, only }) => only === "position" && keywords.has(parameter));
  if (placed.length)
    raise(
      "TypeError",
      `${name}() got some positional-only arguments passed as keyword arguments: '${placed.map((each) => each.name).join(", ")}'`,
      at,
    );
  const [unknown] = keywords.keys();
  if (unknown !== undefined) raise("TypeError", `${name}() got an unexpected keyword argument '${unknown}'`, at);
  if (next < args.values.length) {
    const optional = parameters.filter(({ name, only }) => defaults.has(name) && only !== "keyword").length;
    raise(
      "TypeError",
      `${name}() takes ${accepted(next, optional)} but ${args.values.length} ${args.values.length === 1 ? "was" : "were"} given`,
      at,
    );
  }
  for (const [kind, names] of [["positional", missing] as const, ["keyword-only", missingNamed] as const])
    if (names.length)
      raise(
        "TypeError",
        `${name}() missing ${names.length} required ${kind} ${names.length === 1 ? "argument" : "arguments"}: ${listed(names)}`,
        at,
      );
  return cells;
}

const accepted = (count: number, optional: number): string =>
  optional
    ? `from ${count - optional} to ${count} positional arguments`
    : `${count} positional ${count === 1 ? "argument" : "arguments"}`;

/** `a`, `a and b`, `a, b, and c` */
const listed = (names: readonly string[]): string =>
  names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;
