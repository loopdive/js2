// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python-visible container tracking. Evaluator undo records are not Python references. */
import { refuse } from "../diagnostics.js";
import type { Evaluator } from "./evaluator.js";
import { raise } from "./errors.js";
import { isWeakReference, sweepWeakRefs } from "./weak-references.js";
import { rootsOf } from "./references.js";
import { bool, Cells, int, ModuleObject, type Builtin, type Instance, type Value } from "./values.js";

function tracked(value: Value, untracked: WeakSet<Value>): boolean {
  switch (value.kind) {
    // Dynamic values are restricted to int, float, str and bool.
    case "dynamic":
      return false;
    case "tuple":
      return value.items.length !== 0 && !untracked.has(value);
    case "none":
    case "bool":
    case "int":
    case "wide":
    case "float":
    case "str":
    case "bytes":
    case "complex":
    case "ellipsis":
    case "NotImplementedType":
    case "range":
    case "bytearray":
    case "code":
      return false;
    default:
      return true;
  }
}

function collect(run: Evaluator, untracked: WeakSet<Value>): Value {
  const roots = rootsOf(run);
  for (const operand of run.operands ?? []) roots.keep(operand);
  const refs: Instance[] = [];
  roots.reaches((value) => {
    if (value.kind === "instance" && isWeakReference(value)) refs.push(value);
    // CPython can untrack a tuple after its members are known to be atomic.
    if (value.kind === "tuple" && value.items.every((v) => !tracked(v, untracked))) untracked.add(value);
    return false;
  });
  sweepWeakRefs(run, roots, refs);
  let collected = 0;
  for (const object of run.candidates!) {
    if (roots.has(object)) continue;
    run.candidates!.delete(object);
    if (roots.disconnectedCycle(object)) collected++;
  }
  // Subclass registries are weak. Walk them after tracing, never as roots.
  if (!roots.uncertain) {
    const pending = new Set([run.object, ...run.builtinBases.values()]);
    for (const base of pending) {
      for (const [key, child] of base.subclasses) {
        if (!roots.has(child)) run.heap.delete(base.subclasses, key);
        else if (child.kind === "class") pending.add(child);
      }
    }
  }
  return int(collected);
}

export function gcModule(run: Evaluator): ModuleObject {
  const untracked = new WeakSet<Value>();
  run.candidates ??= new Set();
  run.operands ??= [];
  const cells = new Cells();
  // Automatic cycle collection is independent of explicit collect() and reference-counted releases.
  for (const name of ["isenabled", "enable", "disable"]) {
    cells.set(name, {
      kind: "builtin",
      name,
      call: ({ values, keywords }, at) => {
        if (values.length || keywords.size) return raise("TypeError", "gc." + name + "() takes no arguments", at);
        if (name === "isenabled") return run.settings.get("gc") ?? bool(true);
        return run.configure("gc", bool(name === "enable"));
      },
    });
  }
  cells.set("is_tracked", {
    kind: "builtin",
    name: "is_tracked",
    call: ({ values, keywords }, at) => {
      if (values.length !== 1 || keywords.size)
        return raise("TypeError", "gc.is_tracked() takes exactly one argument", at);
      return bool(tracked(values[0]!, untracked));
    },
  });
  cells.set("collect", {
    kind: "builtin",
    name: "collect",
    call: ({ values, keywords }, at) => {
      if (values.length || keywords.size) return refuse("collecting a specific GC generation is not supported", at);
      return collect(run, untracked);
    },
  });
  return new ModuleObject("gc", cells, "library");
}

export function getRefcount(run: Evaluator): Builtin {
  return {
    kind: "builtin",
    name: "getrefcount",
    call: ({ values, keywords }, at) => {
      if (values.length !== 1 || keywords.size)
        return raise("TypeError", "sys.getrefcount() takes exactly one argument", at);
      const target = values[0]!;
      if (target.kind === "dynamic") return refuse("reference counting needs a known object", at);
      // Immortal constants in the 32-bit guest use _Py_IMMORTAL_INITIAL_REFCNT.
      if (
        target.kind === "none" ||
        target.kind === "bool" ||
        target.kind === "ellipsis" ||
        target.kind === "NotImplementedType" ||
        (target.kind === "int" && target.value >= -5 && target.value <= 256) ||
        (target.kind === "tuple" && !target.items.length) ||
        ((target.kind === "str" || target.kind === "bytes") && target.value.length <= 1)
      )
        return int(0x70000000);
      const roots = rootsOf(run);
      return int(roots.count(target) + 1);
    },
  };
}
