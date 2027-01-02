// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A class body executes in the exact mapping returned by its metaclass. */
import { refuse } from "../diagnostics.js";
import { eachStatement } from "../names.js";
import type { ClassDefinition, Node } from "../syntax.js";
import { raise, Raised } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import type { Heap } from "./heap.js";
import { itemOf, setItem } from "./items.js";
import { Scope } from "./scope.js";
import { Cells, type DictObject, type Instance, str, tuple, typeName, type Value } from "./values.js";

export function classDictionary(value: Value): DictObject | undefined {
  if (value.kind === "dict") return value;
  if (value.kind === "instance" && value.container?.kind === "dict") return value.container;
  return undefined;
}

export class PreparedScope extends Scope {
  constructor(
    private readonly run: Evaluator,
    private readonly mapping: Instance | DictObject,
    outer: Scope,
    qualified: string,
    private readonly definition: ClassDefinition,
  ) {
    super(classDictionary(mapping)?.cells ?? new Cells(), outer, outer.module, "class", qualified);
  }

  override get locals(): Instance | DictObject {
    return this.mapping;
  }

  override find(name: string, at: Node): Value | undefined {
    if (this.mapping.kind === "dict" || this.globals.has(name)) return super.find(name, at);
    try {
      return itemOf(this.run, this.mapping, str(name), at);
    } catch (e) {
      if (!(e instanceof Raised && e.exception === "KeyError")) throw e;
      return this.outer!.find(name, at);
    }
  }

  override assign(heap: Heap, name: string, value: Value): void {
    if (this.globals.has(name) || this.nonlocals.has(name)) super.assign(heap, name, value);
    else setItem(this.run, this.mapping, str(name), value, this.statement ?? this.definition);
  }

  override remove(heap: Heap, name: string): boolean {
    if (this.globals.has(name) || this.nonlocals.has(name) || this.mapping.kind === "dict")
      return super.remove(heap, name);
    const at = this.statement ?? this.definition;
    if (this.run.special(this.mapping, "__delitem__", [str(name)], at)) return true;
    if (classDictionary(this.mapping)) return super.remove(heap, name);
    return refuse("deletion from this prepared namespace is not supported", at);
  }
}

export function preparedMapping(value: Value, meta: string, at: Node): Instance | DictObject {
  if (value.kind === "dict" || (value.kind === "instance" && value.type.find("__getitem__"))) return value;
  return raise("TypeError", `${meta}.__prepare__() must return a mapping, not ${typeName(value)}`, at);
}

/** Names stored through the first parameter of a method, in source order. */
export function staticAttributes(at: ClassDefinition): Value {
  const names = new Set<string>();
  for (const method of at.body ?? []) {
    if (method.kind !== "function" || !method.parameters.length) continue;
    const self = method.parameters[0]!.name;
    eachStatement(method.body ?? [], (stmt) => {
      if (stmt.kind !== "assign" && stmt.kind !== "augmented") return;
      for (const key of [stmt.target, ...(stmt.kind === "assign" ? (stmt.also ?? []) : [])])
        if (key.kind === "attribute" && key.object.kind === "name" && key.object.name === self) names.add(key.name);
    });
  }
  return tuple([...names].map(str));
}
