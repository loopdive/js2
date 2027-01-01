// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python ownership and release notifications share the same root graph. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import type { Evaluator } from "./evaluator.js";
import { rootsOf } from "./references.js";
import { type Cells, type Instance, NONE, type Value } from "./values.js";

export function visible(run: Evaluator, object: Value, at: Node, owner = "weak reference"): Value {
  const roots = rootsOf(run);
  for (const value of run.operands ?? []) roots.keep(value);
  if (roots.reaches((value) => value === object)) return object;
  if (roots.uncertain || object.kind === "class" || roots.cycleThrough(object))
    return refuse(`cannot determine ${owner} lifetime`, at);
  return NONE;
}

/** Cache direct module bindings to avoid walking the heap for a global owner. */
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

/** Deliver newest first and remove before calling user code. Each callback
 * can change which of the remaining targets are reachable. */
export function forReleased(
  run: Evaluator,
  at: Node,
  pending: Cells | undefined,
  targetOf: (entry: Instance) => Value,
  notify: (entry: Instance, target: Value) => void,
  shutdown = false,
): void {
  if (!pending?.size || run.inCallback) return;
  const owner = pending === run.finalizers ? "finalizer" : "weak reference";
  run.inCallback = true;
  try {
    for (const [key, entry] of [...pending].reverse()) {
      if (entry.kind !== "instance") refuse(`conditional ${owner} lifetime`, at);
      const target = targetOf(entry);
      if (!shutdown && (globallyBound(run, target) || visible(run, target, at, owner) !== NONE)) continue;
      run.heap.delete(pending, key);
      notify(entry, target);
    }
  } finally {
    run.inCallback = false;
  }
}
