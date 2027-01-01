// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A reference without a callback is shared. Neither link belongs to Python's strong object graph. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import type { Evaluator } from "./evaluator.js";
import { rootsOf } from "./references.js";
import { bool, Cells, Instance, NONE, type Value } from "./values.js";

import type { References } from "./references.js";

const references = new WeakMap<Value, Instance>();
const targets = new WeakMap<Instance, Value>();

export function weakReference(run: Evaluator, cls: Value, target: Value, callback: Value, at: Node): Value {
  if (cls.kind !== "class" || cls.name !== "ReferenceType" || !cls.isFromLibrary)
    return refuse("subclassing weakref.ref is not supported", at);
  if (
    target.kind !== "class" &&
    target.kind !== "function" &&
    target.kind !== "method" &&
    !(target.kind === "instance" && target.type.hasWeakRef)
  ) {
    if (["builtin", "iterator", "memoryview", "set", "frozenset", "dynamic", "descriptor"].includes(target.kind))
      return refuse("weak references to this object are not supported", at);
    return NONE;
  }
  run.operands ??= [];
  const existing = references.get(target);
  if (existing && callback.kind === "none") return existing;
  const ref = new Instance(cls);
  ref.cells.set("_callback", callback);
  if (callback.kind === "none") references.set(target, ref);
  else run.heap.set((run.weakCallbacks ??= new Cells()), String(ref.cells.born), ref);
  targets.set(ref, target);
  return ref;
}

function visible(run: Evaluator, object: Value, at: Node): Value {
  const roots = rootsOf(run);
  for (const value of run.operands ?? []) roots.keep(value);
  if (roots.reaches((value) => value === object)) return object;
  if (roots.uncertain || object.kind === "class" || roots.cycleThrough(object))
    return refuse("cannot determine weak reference lifetime", at);
  return NONE;
}

export function referenceTo(run: Evaluator, object: Value, at: Node): Value {
  return refsTo(run, object, at)[0] ?? NONE;
}

/** Iterate pending callbacks in reverse registration order. Cache direct
 * module bindings so a global owner does not force a heap walk per statement. */
const bindings = new WeakMap<Value, { module: string; key: string }>();
function globallyBound(run: Evaluator, target: Value): boolean {
  const owner = bindings.get(target);
  if (owner) {
    const module = run.modules.get(owner.module);
    if (module?.kind === "module" && module.cells.peek(owner.key) === target) return true;
  }
  const scope = target.kind === "instance" ? target.type.annotationScope?.module : undefined;
  const name = scope?.cells.get("__name__");
  const module = name?.kind === "str" ? run.modules.get(name.value) : undefined;
  if (scope && name?.kind === "str" && module?.kind === "module" && module.cells === scope.cells)
    for (const [key, value] of scope.cells)
      if (value === target) {
        bindings.set(target, { module: name.value, key });
        return true;
      }
  return false;
}

export function deliverCallbacks(run: Evaluator, at: Node): void {
  const pending = run.weakCallbacks;
  if (!pending?.size || run.inCallback) return;
  run.inCallback = true;
  try {
    for (const [key, ref] of [...pending].reverse()) {
      if (ref.kind !== "instance") refuse("conditional weak reference lifetime", at);
      const target = targets.get(ref)!;
      if (globallyBound(run, target) || visible(run, target, at) !== NONE) continue;
      run.heap.delete(pending, key);
      const base = references.get(target);
      if (base) run.heap.set(base.cells, "_dead", bool(true));
      run.heap.set(ref.cells, "_dead", bool(true));
      const callback = ref.cells.get("_callback")!;
      run.heap.set(ref.cells, "_callback", NONE);
      if (visible(run, ref, at) !== NONE) run.call(callback, { values: [ref], keywords: new Map() }, at);
    }
  } finally {
    run.inCallback = false;
  }
}

export function refsTo(run: Evaluator, object: Value, at: Node): Value[] {
  const result: Value[] = [];
  const base = references.get(object);
  if (base && visible(run, base, at) !== NONE) result.push(base);
  if (run.weakCallbacks)
    for (const ref of [...run.weakCallbacks.values()].reverse()) {
      if (ref.kind === "instance" && targets.get(ref) === object && visible(run, ref, at) !== NONE) result.push(ref);
    }
  return result;
}

export function dereference(run: Evaluator, ref: Value, at: Node): Value {
  if (ref.kind === "instance" && ref.cells.has("_dead")) return NONE;
  const target = ref.kind === "instance" && targets.get(ref);
  return target ? visible(run, target, at) : refuse("expected a weak reference", at);
}

export const isWeakReference = (ref: Instance): boolean => targets.has(ref);

/** A referent can predate the first import of gc. Inspect reachable weakrefs
 * during collection rather than relying on the allocation candidates list. */
export function sweepWeakRefs(run: Evaluator, roots: References, refs: readonly Instance[]): void {
  if (roots.uncertain) return;
  for (const ref of refs) {
    const target = targets.get(ref);
    if (!target || roots.has(target) || ref.cells.has("_dead") || ref.cells.get("_callback") !== NONE) continue;
    if (target.kind === "class" || (target.kind === "instance" && target.type.find("__del__"))) continue;
    run.heap.set(ref.cells, "_dead", bool(true));
  }
}
