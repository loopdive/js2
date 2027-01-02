// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Resolve bases before metaclass selection and validate later mixin changes. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { attributeOrNone } from "./attributes.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { type ClassObject, isType, NONE, tuple, type Tuple, type Value } from "./values.js";

/** PEP 560. Each non-type hook sees the same original tuple, even if an earlier
 * hook removed or expanded a base. Insertions are not recursively resolved. */
export function resolveBases(run: Evaluator, bases: readonly Value[], at: Node) {
  let original: Tuple | undefined;
  let changed: Value[] | undefined;
  for (const [i, base] of bases.entries()) {
    if (!isType(base)) {
      const hook = attributeOrNone(run, base, "__mro_entries__", at);
      if (hook) {
        original ??= tuple(bases);
        const entries = run.call(hook, { values: [original], keywords: new Map() }, at);
        if (entries.kind !== "tuple") return raise("TypeError", "__mro_entries__ must return a tuple", at);
        changed ??= bases.slice(0, i);
        changed.push(...entries.items);
        continue;
      }
    }
    changed?.push(base);
  }
  return { resolved: changed ?? bases, original };
}

export function baseClasses(run: Evaluator, bases: readonly Value[], at: Node): ClassObject[] {
  const classes: ClassObject[] = [];
  for (const value of bases) {
    if (value.kind === "builtin" && value.name === "TypeAliasType")
      return raise("TypeError", "type 'typing.TypeAliasType' is not an acceptable base type", at);
    if (value === run.builtins.get("bool")) return raise("TypeError", "type 'bool' is not an acceptable base type", at);
    if (value === run.object || value.kind === "annotation") continue;
    const base = value.kind === "class" ? value : run.builtinBases.get(value);
    if (!base) return refuse("only a class of the program can be extended", at);
    if (classes.includes(base)) return raise("TypeError", `duplicate base class ${base.name}`, at);
    classes.push(base);
  }
  const layouts = new Set(classes.flatMap((base) => base.order.filter((part) => part.builtin && part !== run.type)));
  if (layouts.size > 1) return raise("TypeError", "multiple bases have instance lay-out conflict", at);
  return classes;
}

/** Recompute C3 when adding or dropping mixins that contribute no storage. */
export function replaceBases(run: Evaluator, cls: ClassObject, value: Value, at: Node) {
  if (value.kind !== "tuple") return raise("TypeError", "can only assign tuple to " + cls.name + ".__bases__", at);
  if (!value.items.length)
    return raise("TypeError", "can only assign non-empty tuple to " + cls.name + ".__bases__", at);
  const next = baseClasses(run, value.items, at);
  const prev = cls.bases;
  if (prev.length === next.length && prev.every((base, i) => base === next[i])) return NONE;
  if (next.some((base) => base.order.includes(cls)))
    return raise("TypeError", "a __bases__ item causes an inheritance cycle", at);
  const layout = (bases: readonly ClassObject[]) =>
    bases.filter((b) => b.builtin || b.slots?.size !== 0 || b.bases.length);
  const before = layout(prev),
    after = layout(next);
  if (
    !cls.definition ||
    cls.subclasses.size ||
    !prev.length ||
    !next.length ||
    before.length !== after.length ||
    before.some((b, i) => b !== after[i])
  )
    return refuse("changing class layout or the bases of a class with descendants", at);
  cls.replaceBases(run.heap, next, at);
  const id = String(cls.cells.born);
  for (const b of prev) if (!next.includes(b)) run.heap.delete(b.subclasses, id);
  for (const b of next) if (!prev.includes(b)) run.heap.set(b.subclasses, id, cls);
  return NONE;
}
