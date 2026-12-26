// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's statements at compile time. */
import { refuse } from "../diagnostics.js";
import type {
  ArithmeticOperator,
  ClassDefinition,
  FunctionDefinition,
  Node,
  Statement,
  StatementOf,
} from "../syntax.js";
import { branched } from "./branches.js";
import { classOf } from "./classes.js";
import { Ended, Raised } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { evaluate, functionOf, truthOf } from "./expressions.js";
import { runFor, runWhile } from "./loops.js";
import { operated } from "./operators.js";
import type { Scope } from "./scope.js";
import { assign, reference, remove } from "./targets.js";
import { reprOf, textOf } from "./text.js";
import { type ListObject, NONE, str, tuple, type Value } from "./values.js";

/** How control leaves a block before its end. */
export type Completion = { readonly kind: "return"; readonly value: Value } | "break" | "continue" | undefined;

type Run<K extends Statement["kind"], Result> = (run: Evaluator, scope: Scope, statement: StatementOf<K>) => Result;

/** The statements that control can leave a block from. */
const CONTROL = {
  if: (run, scope, at) =>
    branched<Completion>(
      run,
      truthOf(run, scope, at.condition),
      () => runStatements(run, scope, at.then),
      () => runStatements(run, scope, at.otherwise),
      at,
      (_, left, right) =>
        left || right
          ? refuse("'return', 'break' and 'continue' under a condition known only at run time are not supported", at)
          : undefined,
    ),
  while: runWhile,
  for: runFor,
  with: (run, scope, at) => {
    const contexts = at.items.map(({ context, target }) => {
      const value = evaluate(run, scope, context);
      const entered = run.callMethod(value, "__enter__", [], context);
      if (target) assign(run, scope, target, entered);
      return value;
    });
    const end = guarded(run, scope, at, contexts);
    for (const context of contexts.reverse()) run.callMethod(context, "__exit__", [NONE, NONE, NONE], at);
    return end;
  },
  return: (run, scope, { value }) => ({ kind: "return", value: value ? evaluate(run, scope, value) : NONE }),
  raise: (run, scope, at) => {
    const { error, cause } = at;
    if (!error || cause) return refuse("only 'raise' with an exception alone is supported", at);
    const [callee, args] = error.kind === "call" ? [error.callee, error.args] : [error, []];
    if (callee.kind !== "name" || args.length > 1) return refuse("only a built-in exception can be raised", at);
    const textFor = callee.name === "KeyError" ? reprOf : textOf;
    const text = args[0] ? textFor(run, evaluate(run, scope, args[0]), at) : str("");
    return run.raiseText(callee.name, text, at, true);
  },
  break: () => "break",
  continue: () => "continue",
} satisfies { readonly [K in Statement["kind"]]?: Run<K, Completion> };

const IN_PLACE: Partial<Record<ArithmeticOperator, string>> = {
  "+": "__iadd__",
  "-": "__isub__",
  "*": "__imul__",
  "/": "__itruediv__",
  "//": "__ifloordiv__",
  "%": "__imod__",
  "**": "__ipow__",
  "@": "__imatmul__",
};

const EFFECT: { readonly [K in Exclude<Statement["kind"], keyof typeof CONTROL>]: Run<K, void> } = {
  function: (run, scope, at) => {
    if (at.isGenerator) refuse("a function with 'yield' is not supported", at);
    define(run, scope, at, () => functionOf(run, scope, at.name, at.parameters, at.body, at));
  },
  class: (run, scope, at) => define(run, scope, at, () => classOf(run, scope, at)),
  from: (run, scope, at) => {
    const module = run.importModule(at.module, at);
    for (const { name, local, position } of at.names) {
      const found = module.origin === "absent" ? undefined : module.cells.get(name);
      bind(run, scope, local, found ?? run.importModule(`${at.module}.${name}`, { position }));
    }
  },
  import: (run, scope, { module, local, ...at }) => {
    const imported = run.importModule(module, at);
    bind(run, scope, local ?? module.split(".")[0]!, local ? imported : run.importModule(module.split(".")[0]!, at));
  },
  global: (_, scope, { names }) => {
    for (const name of names) scope.globals.add(name);
  },
  try: (_run, _scope, at) => refuse("'try' in a program without types is not supported", at),
  pass: () => {},
  future: () => {},
  declaration: () => {},
  expression: (run, scope, { value }) => {
    evaluate(run, scope, value);
  },
  assign: (run, scope, { target, also = [], value }) => {
    const given = evaluate(run, scope, value);
    for (const each of [target, ...also]) assign(run, scope, each, given);
  },
  augmented: (run, scope, at) => {
    const place = reference(run, scope, at.target);
    const old = place.read();
    const value = evaluate(run, scope, at.value);
    place.write(changedInPlace(run, at.operator, old, value, at) ?? operated(run, at.operator, old, value, at));
  },
  assert: (run, scope, at) => {
    const condition = truthOf(run, scope, at.condition);
    // What the library asserts is what it can do.
    if (scope.module.isLibrary && condition.kind === "bool" && !condition.value && at.message?.kind === "str")
      refuse(at.message.value, at);
    run.assert(
      condition,
      scope.module.isLibrary ? "NotImplementedError" : "AssertionError",
      () => (at.message ? textOf(run, evaluate(run, scope, at.message), at.message) : str("")),
      at,
    );
  },
  delete: (run, scope, { targets }) => {
    for (const target of targets) remove(run, scope, target);
  },
};

export function runStatements(run: Evaluator, scope: Scope, statements: readonly Statement[]): Completion {
  for (const statement of statements) {
    run.residual.position = run.lineOf(scope, statement);
    if (statement.kind in CONTROL) {
      const end = (CONTROL[statement.kind as keyof typeof CONTROL] as Run<Statement["kind"], Completion>)(
        run,
        scope,
        statement,
      );
      if (end) return end;
    } else (EFFECT[statement.kind as keyof typeof EFFECT] as Run<Statement["kind"], void>)(run, scope, statement);
  }
  return undefined;
}

const bind = (run: Evaluator, scope: Scope, name: string, value: Value): void =>
  run.heap.set(scope.target(name), name, value);

/** The decorators are evaluated before the definition and called behind it, the last one first. */
function define(
  run: Evaluator,
  scope: Scope,
  { name, decorators = [] }: FunctionDefinition | ClassDefinition,
  make: () => Value,
): void {
  const callees = decorators.map((decorator) => evaluate(run, scope, decorator));
  const value = callees.reduceRight<Value>(
    (made, callee, index) => run.call(callee, { values: [made], keywords: new Map() }, decorators[index]!),
    make(),
  );
  bind(run, scope, name, value);
}

/** What `old operator= value` makes of `old` itself; undefined if it makes a new value. */
function changedInPlace(
  run: Evaluator,
  operator: ArithmeticOperator,
  old: Value,
  value: Value,
  at: Node,
): Value | undefined {
  if (old.kind !== "list") return run.special(old, IN_PLACE[operator] ?? "", [value], at);
  if (operator === "+") run.callMethod(old, "extend", [value], at);
  else run.heap.set(old.cells, "items", tuple((operated(run, operator, old, value, at) as ListObject).items));
  return old;
}

/** The code of a `with`. Its contexts learn about no exception, so one that belongs to the program may not see any. */
function guarded(run: Evaluator, scope: Scope, at: StatementOf<"with">, contexts: readonly Value[]): Completion {
  if (contexts.every((context) => context.kind === "instance" && context.type.isFromLibrary))
    return runStatements(run, scope, at.body);
  const unsupported = (): never => refuse("a 'with' whose code may raise an exception is not supported", at);
  let end: Completion;
  const code = run.residual.inside(() => {
    try {
      end = runStatements(run, scope, at.body);
    } catch (error) {
      if (error instanceof Raised || error instanceof Ended) unsupported();
      throw error;
    }
  });
  // Anything but a call that prints can fail.
  if (code.some(({ kind }) => kind !== "expression")) unsupported();
  run.residual.append(code);
  return end;
}
