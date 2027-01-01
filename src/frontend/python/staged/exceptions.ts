// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `raise` and `try`: exceptions that the evaluated program catches at compile time. */
import { refuse } from "../diagnostics.js";
import { handleGroups } from "./exception-groups.js";
import type { Handler, Expression, Node, Statement, StatementOf } from "../syntax.js";
import { setAttribute } from "./attributes.js";
import { type Completion, resumed } from "./completions.js";
import { Ended, raise, Raised } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { evaluate } from "./expressions.js";
import type { Scope } from "./scope.js";
import { tracebackOf } from "./tracebacks.js";
import { runStatements } from "./statements.js";
import { textOf } from "./text.js";
import { bool, type ClassObject, Instance, str, tuple, type Value, NONE, typeName } from "./values.js";

export function isException(run: Evaluator, type: ClassObject): boolean {
  const root = run.builtins.get("BaseException");
  return root?.kind === "class" && type.order.includes(root);
}

/** Python validates the complete tuple before testing a match. Handler
 * matching uses actual inheritance, without invoking __instancecheck__. */
export function handlerTypes(run: Evaluator, value: Value, at: Node): readonly ClassObject[] {
  const types = value.kind === "tuple" ? value.items : [value];
  if (!types.every((type): type is ClassObject => type.kind === "class" && isException(run, type)))
    return raiseInstance(
      run,
      "TypeError",
      "catching classes that do not inherit from BaseException is not allowed",
      at,
    );
  return types;
}

export function catches(run: Evaluator, error: Instance, value: Value, at: Node): boolean {
  return handlerTypes(run, value, at).some((type) => error.type.order.includes(type));
}

function normalized(run: Evaluator, given: Value, at: Node, cause = false): Instance {
  if (given.kind === "instance" && isException(run, given.type)) return given;
  if (given.kind !== "class" || !isException(run, given))
    return raise(
      "TypeError",
      cause ? "exception causes must derive from BaseException" : "exceptions must derive from BaseException",
      at,
    );
  const made = run.call(given, { values: [], keywords: new Map() }, at);
  if (made.kind === "instance" && isException(run, made.type)) return made;
  return raise(
    "TypeError",
    "calling <class '" +
      nameOf(given) +
      "'> should have returned an instance of BaseException, not <class '" +
      typeName(made) +
      "'>",
    at,
  );
}

/** If the exception was caught further out, cut the back edge before linking it again. */
export function linkContext(run: Evaluator, value: Instance, prior: Instance): void {
  if (value === prior) return;
  const seen = new Set<Instance>();
  for (let p: Value | undefined = prior; p?.kind === "instance" && !seen.has(p); ) {
    seen.add(p);
    const next: Value | undefined = p.cells.get("__context__");
    if (next === value) {
      run.heap.set(p.cells, "__context__", NONE);
      break;
    }
    p = next;
  }
  run.heap.set(value.cells, "__context__", prior);
}

export function runRaise(run: Evaluator, scope: Scope, at: StatementOf<"raise">): never {
  if (!at.error) throw run.handled.at(-1) ?? raise("RuntimeError", "No active exception to reraise", at);
  const value = normalized(run, evaluate(run, scope, at.error), at.error);
  if (at.cause) {
    const from = evaluate(run, scope, at.cause);
    const cause = from.kind === "none" ? from : normalized(run, from, at.cause, true);
    run.heap.set(value.cells, "__cause__", cause);
    run.heap.set(value.cells, "__suppress_context__", bool(true));
  }
  const last = run.handled.at(-1);
  if (last) linkContext(run, value, exceptionOf(run, last));
  throw new Raised(nameOf(value.type), "", at, value, undefined, () => textOf(run, value, at));
}

/** As a report names it. */
function nameOf(type: ClassObject): string {
  const [module, name] = [type.find("__module__"), type.find("__qualname__")];
  const shown = name?.kind === "str" ? name.value : type.name;
  return module?.kind === "str" && module.value !== "__main__" ? `${module.value}.${shown}` : shown;
}

export function runTry(run: Evaluator, scope: Scope, at: StatementOf<"try">): Completion {
  let end: Completion;
  try {
    end = handling(run, scope, at, () => runStatements(run, scope, at.body));
  } catch (error) {
    if (error instanceof Ended && at.last.length) refuse(LATER, at);
    // What `finally` returns takes the place of the exception.
    if (!(error instanceof Raised) || !at.last.length) throw error;
    const own = whileHandling(run, error, () => runStatements(run, scope, at.last));
    if (own) return own;
    throw error;
  }
  // Unless that leaves the block in a way of its own.
  return resumed(run, runStatements(run, scope, at.last), "end", () => end, at);
}

function handling(run: Evaluator, scope: Scope, at: StatementOf<"try">, bodyStep: () => Completion): Completion {
  const reaches = (name: string): boolean =>
    !!at.handlers[0]?.star || at.last.length > 0 || isCaught(run, scope, at, name);
  const { end, raised } = contained(run, bodyStep, LATER, at, reaches);
  if (!raised) return resumed(run, end, "end", () => runStatements(run, scope, at.otherwise), at);
  if (at.handlers[0]?.star) {
    handleGroups(run, scope, at, raised);
    return;
  }
  const value = exceptionOf(run, raised);
  const handler = whileHandling(run, raised, () =>
    at.handlers.find((clause) => {
      const { type } = clause;
      run.trace?.(scope, type ?? clause, "line");
      return !type || catches(run, value, evaluate(run, scope, type), type);
    }),
  );
  if (!handler) throw raised;
  return handle(run, scope, handler, raised, value);
}

export function handle(run: Evaluator, scope: Scope, handler: Handler, raised: Raised, value: Instance): Completion {
  const { name, body } = handler;
  tracebackOf(run, raised, value, scope);
  if (name !== undefined) scope.assign(run.heap, name, value);
  try {
    return whileHandling(run, raised, () => runStatements(run, scope, body));
  } finally {
    if (name !== undefined) scope.remove(run.heap, name);
  }
}

/** Whether one of the handlers takes an exception of the built-in class `name`, as far as that is known. */
function isCaught(run: Evaluator, scope: Scope, { handlers }: StatementOf<"try">, name: string): boolean {
  const type = run.builtins.get(name);
  return handlers.some((handler) => {
    const caught = handler.type && evaluate(run, scope, handler.type);
    const types = caught?.kind === "tuple" ? caught.items : [caught];
    return types.some(
      (each) =>
        each?.kind !== "class" || !isException(run, each) || type?.kind !== "class" || type.order.includes(each),
    );
  });
}

/** Like PyDict_Next, read the backing dictionary directly. Keep each key
 * and value alive while setattr can call back into Python and clear it. */
export function restoreException(run: Evaluator, self: Value, state: Value, at: Node): Value {
  if (state === NONE) return NONE;
  const dict = state.kind === "instance" ? state.container : state;
  if (dict?.kind !== "dict") return raiseInstance(run, "TypeError", "state is not a dictionary", at);
  for (const [name, value] of dict.cells) setAttribute(run, self, dict.keyOf(name), value, at);
  return NONE;
}

/** A Python exception that may cross a library frame back into user code. */
export function raiseInstance(
  run: Evaluator,
  name: string,
  text: string,
  at: Node,
  fields?: Readonly<Record<string, Value>>,
): never {
  const error = new Raised(name, text, at);
  const instance = exceptionOf(run, error);
  if (fields) for (const [key, value] of Object.entries(fields)) instance.cells.set(key, value);
  throw error;
}

/** There is no frame left in which to invoke BaseException.__init__. */
export function recursionError(run: Evaluator, at: Node, message = "maximum recursion depth exceeded"): never {
  const type = run.builtins.get("RecursionError");
  if (type?.kind !== "class") return raise("RecursionError", message, at);
  const value = new Instance(type);
  value.cells.set("args", tuple([str(message)]));
  const prior = run.handled.at(-1);
  if (prior) linkContext(run, value, exceptionOf(run, prior));
  throw new Raised("RecursionError", message, at, value);
}

export function exceptionOf(run: Evaluator, error: Raised): Instance {
  if (error.value) return error.value;
  const { args, exception, text, at } = error;
  const type = run.builtins.get(exception) ?? refuse(`Python raises ${exception} here`, at);
  const value = run.call(type, { values: args ?? [str(text)], keywords: new Map() }, at) as Instance;
  error.value = value;
  const prior = run.handled.at(-1);
  if (prior && prior !== error) linkContext(run, value, exceptionOf(run, prior));
  return value;
}

/** Preserve the active exception through handlers, finally and __exit__.
 * A builtin error leaving this scope still needs its context before pop. */
export function whileHandling<T>(run: Evaluator, error: Raised, body: () => T): T {
  run.handled.push(error);
  try {
    return body();
  } catch (other) {
    if (other instanceof Raised && other !== error) exceptionOf(run, other);
    throw other;
  } finally {
    run.handled.pop();
  }
}

const LATER = "a 'try' around code that can raise an exception only when it runs is not supported";

/**
 * Run `make`, whose code must not raise when the residual program runs it: there nothing can catch an exception. One
 * that `reaches` nothing that would catch it does no harm.
 */
export function contained(
  run: Evaluator,
  make: () => Completion,
  refusal: string,
  at: Node,
  reaches: (exception: string) => boolean = () => true,
): { readonly end?: Completion; readonly raised?: Raised } {
  let end: Completion;
  let raised: Raised | undefined;
  const code = run.residual.inside(() => {
    try {
      end = make();
    } catch (error) {
      if (error instanceof Ended) refuse(refusal, at);
      if (!(error instanceof Raised)) throw error;
      raised = error;
    }
  });
  if (mayRaise(run, code, reaches)) refuse(refusal, at);
  run.residual.append(code);
  return raised ? { raised } : { end };
}

const HARMLESS_CALLS = /^((?:kernel|webgpu)_\w+|print|str|len|range|float|abs|min|max|append)$/;

/** Whether some of this code of a residual program can raise what Python would raise there, too. */
function mayRaise(run: Evaluator, code: unknown, reaches: (exception: string) => boolean): boolean {
  if (typeof code !== "object" || code === null) return false;
  if (Array.isArray(code)) return code.some((part) => mayRaise(run, part, reaches));
  const node = code as Statement | Expression;
  if (node.kind === "index" && !run.residual.found.has(node)) return true;
  if ((node.kind === "arithmetic" || node.kind === "augmented") && !"+-*".includes(node.operator)) {
    // A numeric division by a nonzero constant cannot raise ZeroDivisionError.
    // The recursive walk still checks both operands.
    if (
      node.kind !== "arithmetic" ||
      !["/", "//", "%"].includes(node.operator) ||
      node.right.kind !== "int" ||
      node.right.value === 0
    )
      return true;
  }
  if (node.kind === "call") {
    const { callee } = node;
    const safeInt =
      callee.kind === "name" &&
      callee.name === "int" &&
      node.args.length === 1 &&
      run.residual.isFiniteClock(node.args[0]);
    if (
      !("name" in callee) ||
      (!safeInt && !run.residual.checkedInsertions.has(node) && !HARMLESS_CALLS.test(callee.name))
    )
      return true;
    // Of a list, which can be empty.
    if (/^m(ax|in)$/.test(callee.name) && node.args.length === 1) return true;
  }
  // The limits of a library, which Python does not know.
  if (node.kind === "raise") {
    const name = nameRaised(node.error!);
    return !name || (name !== "NotImplementedError" && reaches(name));
  }
  return Object.values(node).some((part) => mayRaise(run, part, reaches));
}

const nameRaised = (error: Expression): string | undefined =>
  error.kind === "call" && error.callee.kind === "name" ? error.callee.name : undefined;
