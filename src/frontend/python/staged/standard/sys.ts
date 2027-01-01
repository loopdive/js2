// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The parts of sys that need the current evaluator. */
import { installTracing } from "./tracing.js";
import { raise } from "../errors.js";
import type { Evaluator } from "../evaluator.js";
import { exceptionOf } from "../exceptions.js";
import { cInteger } from "../indices.js";
import { activeFrame } from "../tracebacks.js";
import { type Builtin, type Cells, int, NONE, tuple } from "../values.js";

export function installSys(run: Evaluator, cells: Cells): void {
  const define = (name: string, call: Builtin["call"]) => run.heap.set(cells, name, { kind: "builtin", name, call });
  for (const field of ["exc_info", "exception"])
    define(field, ({ values, keywords }, node) => {
      if (values.length || keywords.size) return raise("TypeError", field + "() takes no arguments", node);
      const error = run.handled.at(-1);
      const instance = error && exceptionOf(run, error);
      if (field === "exception") return instance ?? NONE;
      return instance
        ? tuple([instance.type, instance, instance.cells.get("__traceback__") ?? NONE])
        : tuple([NONE, NONE, NONE]);
    });
  for (const field of ["_getframe", "_getframemodulename"])
    define(field, ({ values, keywords }, node) => {
      const depth = values[0];
      if (values.length > 1 || keywords.size || (depth && depth.kind !== "int"))
        return raise("TypeError", "expected an integer depth", node);
      return field === "_getframe" ? activeFrame(run, depth?.value ?? 0, node) : run.frameModule(depth?.value ?? 0);
    });
  define("intern", ({ values, keywords }, node) => {
    if (values.length !== 1 || keywords.size) return raise("TypeError", "intern() takes exactly one argument", node);
    return run.identities.intern(values[0]!, node);
  });
  installTracing(run, cells);
  define("getrecursionlimit", ({ values, keywords }, at) => {
    if (keywords.size) return raise("TypeError", "sys.getrecursionlimit() takes no keyword arguments", at);
    if (values.length)
      return raise("TypeError", `sys.getrecursionlimit() takes no arguments (${values.length} given)`, at);
    return int(run.recursionLimit);
  });
  define("setrecursionlimit", ({ values, keywords }, at) => {
    if (keywords.size) return raise("TypeError", "sys.setrecursionlimit() takes no keyword arguments", at);
    if (values.length !== 1)
      return raise("TypeError", `sys.setrecursionlimit() takes exactly one argument (${values.length} given)`, at);
    const limit = cInteger(run, values[0]!, at);
    if (limit < 1) return raise("ValueError", "recursion limit must be greater or equal than 1", at);
    const depth = run.frames.length;
    if (depth >= limit)
      return raise(
        "RecursionError",
        `cannot set the recursion limit to ${limit} at the recursion depth ${depth}: the limit is too low`,
        at,
      );
    return run.configure("recursion", int(limit));
  });
}
