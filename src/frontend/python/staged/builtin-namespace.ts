// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python code resolves names through the frame's builtins. The evaluator
 * keeps its original intrinsic identities even when these entries change. */
import type { Node } from "../syntax.js";
import type { Evaluator } from "./evaluator.js";
import { raise } from "./errors.js";
import { bool, NONE, DictObject, str, type Value } from "./values.js";

/** Bootstrap classes against the intrinsic table before publishing the
 * mutable namespace. The prompt writes its own bindings into these cells. */
export function installBuiltins(run: Evaluator, names: Map<string, Value>, at: Node) {
  names.set("True", bool(true));
  names.set("False", bool(false));
  names.set("__debug__", bool(true));
  names.set("None", NONE);
  const module = run.importModule("builtins", at);
  for (const [name, value] of module.cells) if (value.kind === "class") names.set(name, value);
  for (const [name, value] of names) if (!module.cells.has(name)) module.cells.set(name, value);
  run.builtinNamespace = module;
  return module.cells;
}

const missing = new DictObject();
export function namespaceValue(run: Evaluator, dict: DictObject, name: string, at: Node): Value | undefined {
  const direct = dict.cells.get(name);
  if (direct || !dict.keys.size) return direct;
  // An equal key need not be a string. Use dict.get so comparison errors
  // propagate and an absent key stays distinct from a Python None value.
  const value = run.callMethod(dict, "get", [str(name), missing], at);
  return value === missing ? undefined : value;
}

export function builtinValue(run: Evaluator, name: string, at: Node, custom?: DictObject): Value | undefined {
  const dict = custom ?? run.builtinNamespace?.dict;
  return dict ? namespaceValue(run, dict, name, at) : run.builtins.get(name);
}

export function requireBuiltin(run: Evaluator, name: string, at: Node): Value {
  return builtinValue(run, name, at, run.frames.at(-1)?.module.builtinDict) ?? raise("AttributeError", name, at);
}
