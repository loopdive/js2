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
import { findAttribute, requirePresent } from "./attributes.js";
import { branched } from "./branches.js";
import { classOf } from "./classes.js";
import type { Evaluator } from "./evaluator.js";
import { evaluate, functionOf, truthOf } from "./expressions.js";
import { contained, runRaise, runTry } from "./exceptions.js";
import { runFor, runWhile } from "./loops.js";
import { operated, SPECIAL } from "./operators.js";
import type { Scope } from "./scope.js";
import { assign, reference, remove } from "./targets.js";
import { textOf } from "./text.js";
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
  raise: runRaise,
  try: runTry,
  break: () => "break",
  continue: () => "continue",
} satisfies { readonly [K in Statement["kind"]]?: Run<K, Completion> };

const EFFECT: { readonly [K in Exclude<Statement["kind"], keyof typeof CONTROL>]: Run<K, void> } = {
  function: (run, scope, at) => {
    define(run, scope, at, () => functionOf(run, scope, at.name, at.parameters, at.body, at));
  },
  class: (run, scope, at) => define(run, scope, at, () => classOf(run, scope, at)),
  from: (run, scope, at) => {
    const name = scope.module.isLibrary ? absolute(at.module, scope.module.fileName) : at.module;
    const module = run.importModule(name, at);
    for (const { name: part, local, position } of at.names) {
      const found = module.origin === "absent" ? undefined : findAttribute(run, module, part, at);
      if (found) requirePresent(run, found, at);
      bind(run, scope, local, found ?? run.importModule(`${name}.${part}`, { position }));
    }
  },
  import: (run, scope, { module, local, ...at }) => {
    const imported = run.importModule(module, at);
    bind(run, scope, local ?? module.split(".")[0]!, local ? imported : run.importModule(module.split(".")[0]!, at));
  },
  global: (_, scope, { names }) => {
    for (const name of names) scope.globals.add(name);
  },
  nonlocal: (_, scope, at) => {
    for (const name of at.names) {
      if (!scope.outer?.around(name)?.running) refuse(`no binding for nonlocal '${name}' found`, at);
      scope.nonlocals.add(name);
    }
  },
  pass: () => {},
  future: () => {},
  declaration: () => {},
  expression: (run, scope, { value }) => {
    const given = evaluate(run, scope, value);
    run.live?.show(scope, given, value);
  },
  assign: (run, scope, { target, also = [], value }) => {
    const given = evaluate(run, scope, value);
    for (const each of [target, ...also]) assign(run, scope, each, given);
  },
  augmented: (run, scope, at) => {
    const place = reference(run, scope, at.target);
    const old = place.read();
    const value = evaluate(run, scope, at.value);
    place.write(
      changedInPlace(run, at.operator, old, value, at) ?? operated(run, at.operator, old, value, at, `${at.operator}=`),
    );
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

/** The module that `.name` means in the module `from`: a dot for each step up. */
function absolute(name: string, from: string): string {
  const [dots] = /^\.*/.exec(name)!;
  return dots ? [...from.split(".").slice(0, -dots.length), name.slice(dots.length)].join(".") : name;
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
  if (old.kind !== "list") return run.special(old, `__i${SPECIAL[operator]}__`, [value], at);
  if (operator === "+") run.callMethod(old, "extend", [value], at);
  else
    run.heap.set(
      old.cells,
      "items",
      tuple((operated(run, operator, old, value, at, `${operator}=`) as ListObject).items),
    );
  return old;
}

/** The code of a `with`. Its contexts learn about no exception, so one that belongs to the program may not see any. */
function guarded(run: Evaluator, scope: Scope, at: StatementOf<"with">, contexts: readonly Value[]): Completion {
  if (contexts.every((context) => context.kind === "instance" && context.type.isFromLibrary))
    return runStatements(run, scope, at.body);
  const refusal = "a 'with' whose code may raise an exception is not supported";
  const { end, raised } = contained(run, () => runStatements(run, scope, at.body), refusal, at);
  return raised ? refuse(refusal, at) : end;
}
