// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Pickle reduction for user objects with a Python attribute dictionary. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { dictOf } from "./dicts.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { isKnownTrue } from "./operators.js";
import { NONE, tuple, type Instance, type Value } from "./values.js";

export function reduceObject(run: Evaluator, [self, protocol]: readonly Value[], at: Node): Value {
  if (self?.kind !== "instance" || self.descriptorSlots) return refuse("expected an ordinary object for reduction", at);
  const own = run.special(self, "__reduce__", [], at);
  if (own) return own;
  if (protocol?.kind !== "int") return raise("TypeError", "an integer is required", at);
  const registry = run.importModule("copyreg", at);
  if (protocol.value < 2) return legacyReduction(run, self, registry.cells.get("_reconstructor")!, at);
  const named = run.special(self, "__getnewargs_ex__", [], at);
  if (named && (named.kind !== "tuple" || named.items.length !== 2 || named.items[1]?.kind !== "dict"))
    return raise("TypeError", "__getnewargs_ex__ should return a tuple containing a tuple and a dict", at);
  const args = named
    ? named.items[0]
    : (run.special(self, "__getnewargs__", [], at) ?? tuple(self.tupleValue ? [self.tupleValue] : []));
  if (args?.kind !== "tuple") return raise("TypeError", "__getnewargs__ should return a tuple", at);
  const kw = named?.items[1];
  const keywords = kw?.kind === "dict" && kw.cells.size;
  const fn = registry.cells.get(keywords ? "__newobj_ex__" : "__newobj__")!;
  const values = keywords ? [self.type, args, kw!] : [self.type, ...args.items];
  const dict = self.cells.size ? self.dict : NONE;
  const state =
    run.special(self, "__getstate__", [], at) ??
    (self.slotValues?.size ? tuple([dict, dictOf(self.slotValues)]) : dict);
  return tuple([fn, tuple(values), state, NONE, NONE]);
}

/** Protocols 0 and 1 reconstruct immutable storage before applying the instance dictionary. */
function legacyReduction(run: Evaluator, self: Instance, reconstruct: Value, at: Node): Value {
  if (self.type.order.some((base) => base !== run.object && base !== run.tupleBase && !base.definition))
    return refuse("legacy reduction of a native base is not supported", at);
  const ownState = run.special(self, "__getstate__", [], at);
  if (!ownState && self.type.order.some((base) => base.slots?.size))
    return raise("TypeError", "a class that defines __slots__ without defining __getstate__ cannot be pickled", at);
  const state = ownState ?? (self.type.hasDict ? self.dict : NONE);
  const base = self.tupleValue ? run.builtins.get("tuple")! : run.object;
  const args = [reconstruct, tuple([self.type, base, self.tupleValue ?? NONE])];
  if (isKnownTrue(run, state, at)) args.push(state);
  return tuple(args);
}
