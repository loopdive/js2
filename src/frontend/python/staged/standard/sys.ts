// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The parts of sys that need the current evaluator. */
import type { Node } from "../../syntax.js";
import { installTracing } from "./tracing.js";
import { raise } from "../errors.js";
import type { Evaluator } from "../evaluator.js";
import { exceptionOf } from "../exceptions.js";
import { cInteger } from "../indices.js";
import { activeFrame } from "../tracebacks.js";
import { type Builtin, type Cells, int, NONE, tuple, type Value } from "../values.js";

// sys.__stdout__ can itself be reassigned. Keep the original output type
// separate so a saved stream still writes to the original destination.
const outputs = new WeakSet<Value>();

export function printStream(run: Evaluator, file: Value | undefined, at: Node): Value | undefined {
  const sys = run.modules.get("sys");
  if (!file || file.kind === "none") {
    if (sys?.kind !== "module") return;
    file = sys.cells.get("stdout") ?? raise("RuntimeError", "lost sys.stdout", at);
  }
  return file.kind === "instance" && outputs.has(file.type) ? undefined : file;
}

export function installSys(run: Evaluator, cells: Cells): void {
  outputs.add(cells.get("_Output")!);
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
  for (const [name, get] of [
    ["getrecursionlimit", () => run.recursionLimit],
    ["get_int_max_str_digits", () => run.digitLimit],
  ] as const) {
    define(name, ({ values, keywords }, at) => {
      if (keywords.size) return raise("TypeError", "sys." + name + "() takes no keyword arguments", at);
      if (values.length)
        return raise("TypeError", "sys." + name + "() takes no arguments (" + values.length + " given)", at);
      return int(get());
    });
  }
  define("set_int_max_str_digits", ({ values, keywords }, at) => {
    const count = values.length + keywords.size;
    if (count > 1)
      return raise("TypeError", "set_int_max_str_digits() takes at most 1 argument (" + count + " given)", at);
    const digits = values[0] ?? keywords.get("maxdigits");
    if (!digits)
      return raise("TypeError", "set_int_max_str_digits() missing required argument 'maxdigits' (pos 1)", at);
    const limit = cInteger(run, digits, at);
    if (limit !== 0 && limit < 640) return raise("ValueError", "maxdigits must be >= 640 or 0 for unlimited", at);
    return run.configure("digits", int(limit));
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
