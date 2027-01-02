// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Finalizers share the statement boundary with weakref callbacks. A pending
 * registration is bookkeeping, never a Python reference to the instance. */
import type { Node } from "../syntax.js";
import type { Evaluator } from "./evaluator.js";
import { Cells, type Instance, NONE } from "./values.js";
import { forReleased } from "./lifetimes.js";

const registrations = new WeakMap<Instance, Cells>();
export function allocated(run: Evaluator, object: Instance): Instance {
  if (!object.type.find("__del__")) return object;
  let flag = registrations.get(object);
  if (!flag) registrations.set(object, (flag = new Cells()));
  if (!flag.has("registered")) {
    run.heap.set(flag, "registered", NONE);
    run.operands ??= [];
    run.heap.set((run.finalizers ??= new Cells()), String(object.cells.born), object);
  }
  return object;
}

/** Remove before invoking user code. A resurrected object has already
 * received its one automatic call, even if a later __new__ returns it. */
export function finalizeInstances(run: Evaluator, at: Node, shutdown = false): void {
  forReleased(
    run,
    at,
    run.finalizers,
    (object) => object,
    (object) => {
      const fn = object.type.find("__del__");
      if (fn) run.callMethod(run.importModule("sys", at), "_finalize", [fn, object], at);
    },
    shutdown,
  );
}
