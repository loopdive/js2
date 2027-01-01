// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** sys.settrace dispatches through the global callback on entry and f_trace thereafter. */
import { refuse } from "../../diagnostics.js";
import type { Node } from "../../syntax.js";
import { type Evaluator, positional } from "../evaluator.js";
import { raise, Raised } from "../errors.js";
import { exceptionOf } from "../exceptions.js";
import type { Scope } from "../scope.js";
import { activeFrame, tracebackOf } from "../tracebacks.js";
import { type Cells, NONE, str, tuple, type Value } from "../values.js";

export function installTracing(run: Evaluator, cells: Cells): void {
  let notifying = false;
  // Leaving a nested suite restores its enclosing statement before the function returns.
  const last = new WeakMap<Scope, Node>();
  const current = () => run.settings.get("trace") ?? NONE;

  function deliver(
    scope: Scope,
    at: Node,
    event: "call" | "line" | "return" | "exception",
    arg: Value | Raised = NONE,
  ) {
    // Python bodies implementing builtins are not Python frames of the guest.
    if (notifying || scope.module.isLibrary || current() === NONE) return;
    if (event === "line") last.set(scope, at);
    const site = event === "return" ? (last.get(scope) ?? at) : at;
    const frame = activeFrame(run, 0, at, site);
    const callback = event === "call" ? current() : frame.cells.get("f_trace");
    if (!callback || callback === NONE) return;
    const lines = frame.cells.get("f_trace_lines");
    if (event === "line" && lines?.kind === "bool" && !lines.value) return;
    notifying = true;
    try {
      if (arg instanceof Raised) {
        const value = exceptionOf(run, arg);
        arg = tuple([value.type, value, tracebackOf(run, arg, value, scope)]);
      }
      const result = run.call(callback, positional(frame, str(event), arg), at);
      if (result !== NONE) run.heap.set(frame.cells, "f_trace", result);
    } catch (error) {
      if (error instanceof Raised) {
        run.configure("trace", NONE);
        run.heap.set(frame.cells, "f_trace", NONE);
      }
      throw error;
    } finally {
      notifying = false;
    }
  }

  run.heap.set(cells, "gettrace", {
    kind: "builtin",
    name: "gettrace",
    call: ({ values, keywords }, at) => {
      if (values.length || keywords.size) return raise("TypeError", "sys.gettrace() takes no arguments", at);
      return current();
    },
  });
  run.heap.set(cells, "settrace", {
    kind: "builtin",
    name: "settrace",
    call: ({ values, keywords }, at) => {
      if (values.length !== 1 || keywords.size)
        return raise("TypeError", "sys.settrace() takes exactly one argument", at);
      const trace = values[0]!;
      if (trace.kind === "dynamic") return refuse("a trace function must be known during evaluation", at);
      if (trace !== NONE) run.trace = deliver;
      return run.configure("trace", trace);
    },
  });
}
