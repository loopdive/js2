// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python code resolves names through the frame's builtins. The evaluator
 * keeps its original intrinsic identities even when these entries change. */
import { builtinMetadata } from "./builtin-metadata.js";
import type { Node } from "../syntax.js";
import type { Evaluator } from "./evaluator.js";
import { lookupName } from "./dicts.js";
import { raise } from "./errors.js";
import { bool, NONE, type DictObject, str, type Value } from "./values.js";

/** Bootstrap classes against the intrinsic table before publishing the
 * mutable namespace. The prompt writes its own bindings into these cells. */
export function installBuiltins(run: Evaluator, names: Map<string, Value>, at: Node) {
  names.set("True", bool(true));
  names.set("False", bool(false));
  names.set("__debug__", bool(true));
  names.set("None", NONE);
  const module = run.importModule("builtins", at);
  for (const [name, value] of module.cells) if (value.kind === "class") names.set(name, value);
  for (const [name, value] of names) {
    if (!module.cells.has(name)) module.cells.set(name, value);
    // Instances resolve __doc__ through their class after checking their own cells.
    if (value.kind === "class") {
      const doc = builtinMetadata(run, value, "__doc__");
      if (doc) value.cells.set("__doc__", doc);
    }
  }
  run.builtinNamespace = module;
  return module.cells;
}

export function namespaceValue(run: Evaluator, dict: DictObject, name: string, at: Node): Value | undefined {
  const direct = dict.cells.get(name);
  if (direct || !dict.keys.size) return direct;
  // A non-string key may compare equal to the requested name.
  return dict.cells.get(lookupName(run, dict, str(name), at));
}

export function builtinValue(run: Evaluator, name: string, at: Node, custom?: DictObject): Value | undefined {
  const dict = custom ?? run.builtinNamespace?.dict;
  return dict ? namespaceValue(run, dict, name, at) : run.builtins.get(name);
}

export function requireBuiltin(run: Evaluator, name: string, at: Node): Value {
  return builtinValue(run, name, at, run.frames.at(-1)?.module.builtinDict) ?? raise("AttributeError", name, at);
}
