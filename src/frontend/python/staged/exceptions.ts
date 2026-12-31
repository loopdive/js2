// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `raise` and `try`: exceptions that the evaluated program catches at compile time. */
import { refuse } from "../diagnostics.js";
import { handleGroups } from "./exception-groups.js";
import type { Handler, Expression, Node, Statement, StatementOf } from "../syntax.js";
import { isInstanceOf } from "./attributes.js";
import { type Completion, resumed } from "./completions.js";
import { Ended, raise, Raised } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { evaluate } from "./expressions.js";
import type { Scope } from "./scope.js";
import { tracebackOf } from "./tracebacks.js";
import { runStatements } from "./statements.js";
import { textOf } from "./text.js";
import { bool, type ClassObject, type Instance, str } from "./values.js";

export const isException = (type: ClassObject): boolean => type.order.some(({ name }) => name === "BaseException");

export function runRaise(run: Evaluator, scope: Scope, { error, ...at }: StatementOf<"raise">): never {
  if (!error) throw run.handled.at(-1) ?? raise("RuntimeError", "No active exception to reraise", at);
  const given = evaluate(run, scope, error);
  const value = given.kind === "class" ? run.call(given, { values: [], keywords: new Map() }, error) : given;
  if (value.kind !== "instance" || !isException(value.type))
    return raise("TypeError", "exceptions must derive from BaseException", at);
  if (at.cause) {
    const from = evaluate(run, scope, at.cause);
    const cause =
      from.kind === "class" && isException(from) ? run.call(from, { values: [], keywords: new Map() }, at.cause) : from;
    if (cause.kind !== "none" && (cause.kind !== "instance" || !isException(cause.type)))
      return raise("TypeError", "exception causes must derive from BaseException", at);
    run.heap.set(value.cells, "__cause__", cause);
    run.heap.set(value.cells, "__suppress_context__", bool(true));
  }
  const last = run.handled.at(-1);
  if (last) {
    const prior = exceptionOf(run, last);
    if (value !== prior) run.heap.set(value.cells, "__context__", prior);
  }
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
    const own = error instanceof Raised ? runStatements(run, scope, at.last) : undefined;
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
  const handler = at.handlers.find(({ type }) => !type || isInstanceOf(run, value, evaluate(run, scope, type), type));
  if (!handler) throw raised;
  return handle(run, scope, handler, raised, value);
}

export function handle(run: Evaluator, scope: Scope, handler: Handler, raised: Raised, value: Instance): Completion {
  const { name, body } = handler;
  tracebackOf(run, raised, value, scope);
  if (name !== undefined) scope.assign(run.heap, name, value);
  run.handled.push(raised);
  try {
    return runStatements(run, scope, body);
  } finally {
    run.handled.pop();
    if (name !== undefined) scope.remove(run.heap, name);
  }
}

/** Whether one of the handlers takes an exception of the built-in class `name`, as far as that is known. */
function isCaught(run: Evaluator, scope: Scope, { handlers }: StatementOf<"try">, name: string): boolean {
  const type = run.builtins.get(name);
  return handlers.some((handler) => {
    const caught = handler.type && evaluate(run, scope, handler.type);
    const types = caught?.kind === "tuple" ? caught.items : [caught];
    return types.some((each) => each?.kind !== "class" || type?.kind !== "class" || type.order.includes(each));
  });
}

/** A Python exception that may cross a library frame back into user code. */
export function raiseInstance(run: Evaluator, name: string, text: string, at: Node): never {
  const instance = exceptionOf(run, new Raised(name, text, at));
  throw new Raised(name, text, at, instance);
}

export function exceptionOf(run: Evaluator, { value, args, exception, text, at }: Raised): Instance {
  if (value) return value;
  const type = run.builtins.get(exception) ?? refuse(`Python raises ${exception} here`, at);
  return run.call(type, { values: args ?? [str(text)], keywords: new Map() }, at) as Instance;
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
    if (!("name" in callee) || (!safeInt && !HARMLESS_CALLS.test(callee.name))) return true;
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
