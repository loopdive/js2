// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A reference without a callback is shared. Neither link belongs to Python's strong object graph. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import type { Evaluator } from "./evaluator.js";
import { visible, forReleased } from "./lifetimes.js";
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
    !(target.kind === "dict" && target.attributes) &&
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

export function referenceTo(run: Evaluator, object: Value, at: Node): Value {
  return refsTo(run, object, at)[0] ?? NONE;
}

export function deliverCallbacks(run: Evaluator, at: Node): void {
  forReleased(
    run,
    at,
    run.weakCallbacks,
    (ref) => targets.get(ref)!,
    (ref, target) => {
      const base = references.get(target);
      if (base) run.heap.set(base.cells, "_dead", bool(true));
      run.heap.set(ref.cells, "_dead", bool(true));
      const callback = ref.cells.get("_callback")!;
      run.heap.set(ref.cells, "_callback", NONE);
      if (visible(run, ref, at) !== NONE) run.call(callback, { values: [ref], keywords: new Map() }, at);
    },
  );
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
