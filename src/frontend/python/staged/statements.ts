// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's statements at compile time. */
import { refuse } from "../diagnostics.js";
import type { ArithmeticOperator, ClassDefinition, FunctionDefinition, Statement, StatementOf } from "../syntax.js";
import { branched } from "./branches.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { evaluate, functionOf, truthOf } from "./expressions.js";
import { runFor, runWhile } from "./loops.js";
import { operated } from "./operators.js";
import { Scope } from "./scope.js";
import { assign, remove } from "./targets.js";
import { textOf } from "./text.js";
import { ClassObject, NONE, str, type Value } from "./values.js";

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
    const end = runStatements(run, scope, at.body);
    for (const context of contexts.reverse()) run.callMethod(context, "__exit__", [NONE, NONE, NONE], at);
    return end;
  },
  return: (run, scope, { value }) => ({ kind: "return", value: value ? evaluate(run, scope, value) : NONE }),
  raise: (run, scope, at) => {
    const { error } = at;
    const [callee, args] = error.kind === "call" ? [error.callee, error.args] : [error, []];
    if (callee.kind !== "name" || args.length > 1) return refuse("only a built-in exception can be raised", at);
    const text = args[0] ? textOf(run, evaluate(run, scope, args[0]), at) : str("");
    if (text.kind === "str") return raise(callee.name, text.value, at);
    return run.raiseText(callee.name, text, at);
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
    const made = functionOf(run, scope, at.name, at.parameters, at.body, at);
    bind(run, scope, at.name, decorated(run, scope, made, at));
  },
  class: (run, scope, at) => bind(run, scope, at.name, decorated(run, scope, classOf(run, scope, at), at)),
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
    const old = evaluate(run, scope, at.target);
    const value = evaluate(run, scope, at.value);
    if (old.kind === "list" && at.operator === "+") run.callMethod(old, "extend", [value], at);
    else {
      const inPlace = run.special(old, IN_PLACE[at.operator] ?? "", [value], at);
      assign(run, scope, at.target, inPlace ?? operated(run, at.operator, old, value, at));
    }
  },
  assert: (run, scope, at) => {
    const condition = truthOf(run, scope, at.condition);
    // What the library asserts is what it can do.
    if (scope.module.isLibrary && condition.kind === "bool" && !condition.value && at.message?.kind === "str")
      refuse(at.message.value, at);
    run.assert(
      condition,
      "AssertionError",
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

function decorated(
  run: Evaluator,
  scope: Scope,
  value: Value,
  { decorators = [] }: FunctionDefinition | ClassDefinition,
): Value {
  return decorators.reduceRight<Value>(
    (made, decorator) => run.call(evaluate(run, scope, decorator), { values: [made], keywords: new Map() }, decorator),
    value,
  );
}

function classOf(run: Evaluator, scope: Scope, at: ClassDefinition): ClassObject {
  const bases = (at.bases ?? []).map((base) => {
    const found = evaluate(run, scope, base);
    return found.kind === "class" ? found : refuse("only a class of the program can be extended", base);
  });
  const type = new ClassObject(at.name, bases, at, scope.module.isLibrary);
  const inside = new Scope(type.cells, scope, scope.module, "class");
  const { body = [] } = at;
  runStatements(run, inside, body);
  if (type.cells.has("__slots__")) refuse("__slots__ is not supported", at);
  for (const statement of body)
    if (
      (statement.kind === "declaration" || (statement.kind === "assign" && statement.annotation)) &&
      statement.target.kind === "name"
    )
      type.annotated.push(statement.target.name);
  for (const value of type.cells.values()) {
    const method = value.kind === "descriptor" ? value.callee : value;
    if (method.kind === "function") method.owner ??= type;
  }
  return type;
}
