// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python call expansion. A single *argument reaches CALL_FUNCTION_EX intact.
 * With more positional arguments, LIST_EXTEND consumes each star immediately. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { attributeIfAny, attributeOf } from "./attributes.js";
import { dictOf, lookupName, storeKey } from "./dicts.js";
import { raise, Raised } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { itemOf } from "./items.js";
import { reprOf, textOf } from "./text.js";
import { DictObject, typeName, type Value } from "./values.js";

function callName(run: Evaluator, callee: Value, at: Node): string {
  const owner = callee.kind === "method" ? callee.callee : callee;
  if (owner.kind === "function") {
    const module = attributeOf(run, owner, "__module__", at);
    return (module.kind === "str" ? module.value + "." : "") + owner.qualifiedName + "()";
  }
  if (owner.kind === "builtin" || owner.kind === "class") return owner.name + "()";
  const name = reprOf(run, owner, at);
  return name.kind === "str" ? name.value : refuse("the callable representation must be known", at);
}

export function expandStar(run: Evaluator, value: Value, at: Node, callee?: Value): readonly Value[] {
  try {
    return run.iterate(value, at);
  } catch (error) {
    // Don't rewrite a TypeError raised by an iterator or sequence implementation.
    if (!(error instanceof Raised) || error.exception !== "TypeError" || error.at !== at) throw error;
    const type = value.kind === "instance" ? value.type : value.kind === "class" ? value.metaclass : undefined;
    if (type?.find("__iter__") || type?.find("__getitem__") || value.kind === "iterator") throw error;
    const prefix = callee ? callName(run, callee, at) + " argument" : "Value";
    return raise("TypeError", prefix + " after * must be an iterable, not " + typeName(value), at);
  }
}

/** Ask for a value only after checking whether its key is already taken. */
export function unpackMapping(
  run: Evaluator,
  given: Value,
  at: Node,
  accept: (key: Value, value?: Value, stored?: string) => void,
  callee?: Value,
): void {
  if (given.kind === "dict") {
    for (const [slot, one] of given.cells) accept(given.keyOf(slot), one, slot);
    return;
  }
  const keys = given.kind === "instance" && attributeIfAny(run, given, "keys", at);
  if (!keys)
    raise(
      "TypeError",
      callee
        ? callName(run, callee, at) + " argument after ** must be a mapping, not " + typeName(given)
        : "'" + typeName(given) + "' object is not a mapping",
      at,
    );
  const names = run.call(keys, { values: [], keywords: new Map() }, at);
  for (const key of run.iterate(names, at)) accept(key);
}

export function keywordName(key: Value, at: Node): string {
  const text = key.kind === "instance" ? key.strValue : key;
  if (text?.kind !== "str") return raise("TypeError", "keywords must be strings", at);
  return text.value;
}

/** Keep original string subclasses for binding and **kwargs, while exposing
 * ordinary strings to the builtin signature machinery. */
export class ExpandedKeywords extends Map<string, Value> {
  constructor(
    readonly run: Evaluator,
    readonly source: DictObject,
    at: Node,
  ) {
    super();
    for (const [slot, value] of source.cells) {
      this.set(keywordName(source.keyOf(slot), at), value);
    }
  }
}

export function mergeKeywords(
  run: Evaluator,
  callee: Value | undefined,
  at: Node,
  keywords: Map<string, Value> | DictObject,
  given: Value,
): Map<string, Value> | DictObject {
  function add(key: Value, one?: Value, stored?: string) {
    let slot: string;
    if (key.kind === "str" && !(keywords instanceof DictObject)) slot = key.value;
    else {
      if (!(keywords instanceof DictObject)) keywords = dictOf(keywords);
      slot = lookupName(run, keywords, key, at, stored);
    }
    if ((keywords instanceof DictObject ? keywords.cells : keywords).has(slot)) {
      const text = textOf(run, key, at);
      if (text.kind !== "str") return refuse("a repeated keyword must be known", at);
      const prefix = callee ? callName(run, callee, at) + " " : "";
      return raise("TypeError", prefix + "got multiple values for keyword argument '" + text.value + "'", at);
    }
    const value = one ?? itemOf(run, given, key, at);
    if (keywords instanceof DictObject) storeKey(keywords, slot, key, value);
    else keywords.set(slot, value);
  }
  unpackMapping(run, given, at, add, callee);
  return keywords;
}
