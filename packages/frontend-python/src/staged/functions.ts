// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How the arguments of a call reach the parameters. */
import type { Node } from "../syntax.js";
import { dictOf, storeKey } from "./dicts.js";
import { isKnownTrue, isItem } from "./operators.js";
import { ExpandedKeywords, keywordName } from "./unpacking.js";
import { raise } from "./errors.js";
import { type Arguments, Cells, DictObject, type FunctionObject, tuple, str, type Value } from "./values.js";

export function bindArguments(fn: FunctionObject, args: Arguments, at: Node): Cells {
  const { qualifiedName: name, parameters } = fn;
  const defaults = fn.defaultsFor();
  const cells: Cells = new Cells();
  const expanded = args.keywords instanceof ExpandedKeywords ? bindExpanded(fn, args.keywords, at) : undefined;
  const keywords = expanded?.matched ?? new Map(args.keywords);
  let keywordOnly = 0;
  let next = 0;
  const missing: string[] = [];
  const missingNamed: string[] = [];
  for (const { name: parameter, rest, only } of parameters) {
    if (rest === "*") {
      cells.set(parameter, tuple(args.values.slice(next)));
      next = args.values.length;
    } else if (rest === "**") {
      cells.set(parameter, expanded?.extras ?? dictOf(keywords));
      keywords.clear();
    } else {
      const hasPlace = only !== "keyword" && next < args.values.length;
      const named = only === "position" ? undefined : keywords.get(parameter);
      if (hasPlace && named) raise("TypeError", `${name}() got multiple values for argument '${parameter}'`, at);
      const given = hasPlace ? args.values[next++] : named;
      if (named) {
        keywords.delete(parameter);
        if (only === "keyword") keywordOnly++;
      }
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
    const count = args.values.length;
    const given = keywordOnly
      ? `${accepted(count, 0)} (and ${keywordOnly} keyword-only argument${keywordOnly === 1 ? "" : "s"})`
      : count;
    raise(
      "TypeError",
      `${name}() takes ${accepted(next, optional)} but ${given} ${count === 1 && !keywordOnly ? "was" : "were"} given`,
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

/** Compare each original key in parameter order. User equality can mutate
 * the caller's dict, so always bind from the completed merge. */
function bindExpanded(fn: FunctionObject, keywords: ExpandedKeywords, at: Node) {
  const { source, run } = keywords;
  const matched = new Map<string, Value>();
  const extras = fn.parameters.some((p) => p.rest === "**") ? new DictObject() : undefined;
  const named = fn.parameters.filter((p) => !p.rest && p.only !== "position");
  for (const [slot, value] of source.cells) {
    const key = source.keyOf(slot);
    const match = named.find((p) => isKnownTrue(run, isItem(run, key, str(p.name), at), at));
    if (match) {
      if (matched.has(match.name))
        return raise("TypeError", `${fn.qualifiedName}() got multiple values for argument '${match.name}'`, at);
      matched.set(match.name, value);
    } else if (extras) storeKey(extras, slot, key, value);
    else {
      const name = keywordName(key, at);
      if (!fn.parameters.some((p) => p.only === "position" && p.name === name))
        return raise("TypeError", `${fn.qualifiedName}() got an unexpected keyword argument '${name}'`, at);
      matched.set(name, value);
    }
  }
  return { matched, extras };
}

const accepted = (count: number, optional: number): string =>
  optional
    ? `from ${count - optional} to ${count} positional arguments`
    : `${count} positional ${count === 1 ? "argument" : "arguments"}`;

/** `a`, `a and b`, `a, b, and c` */
const listed = (names: readonly string[]): string =>
  names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;
