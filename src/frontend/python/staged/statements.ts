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
import { finalizeInstances } from "./finalizers.js";
import { prepareAnnotations, recordAnnotation } from "./deferred.js";
import { isSetOperation, setOperation, setPayload } from "./sets.js";
import { branched } from "./branches.js";
import { classOf } from "./classes.js";
import { type Completion, joinCompletions, resumed } from "./completions.js";
import type { Evaluator } from "./evaluator.js";
import { evaluate, functionOf, truthOf } from "./expressions.js";
import { contained, exceptionOf, runRaise, runTry, whileHandling } from "./exceptions.js";
import { deliverCallbacks } from "./weak-references.js";
import { crossedFrame, tracebackOf } from "./tracebacks.js";
import { Raised } from "./errors.js";
import { contextMethods } from "./attributes.js";
import { runFrom, runImport } from "./imports.js";
import { runMatch } from "./patterns.js";
import { runLoop } from "./loops.js";
import { isKnownTrue, operated } from "./operators.js";
import { SPECIAL } from "./special-names.js";
import { declareAlias } from "./type-parameters.js";
import type { Scope } from "./scope.js";
import { assign, reference, remove } from "./targets.js";
import { textOf } from "./text.js";
import { isSet, type ListObject, NONE, str, type Value } from "./values.js";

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
      (joiner, left, right) => joinCompletions(joiner, left, right, at),
    ),
  match: runMatch,
  while: runLoop,
  for: runLoop,
  with: (run, scope, at) => guarded(run, scope, at, 0),
  return: (run, scope, { value }) => {
    // A statement call can ignore incompatible return types. Always preserve effects and control flow.
    const discard = typeof scope.running === "object" && scope.running.discard;
    const result = value ? evaluate(run, scope, value, discard) : NONE;
    return { kind: "return", value: discard ? NONE : result };
  },
  raise: runRaise,
  try: runTry,
  break: () => "break",
  continue: () => "continue",
} satisfies { readonly [K in Statement["kind"]]?: Run<K, Completion> };

const EFFECT: { readonly [K in Exclude<Statement["kind"], keyof typeof CONTROL>]: Run<K, void> } = {
  // Only the typed translation makes them (`matches.ts`).
  block: (_, __, at) => refuse("a block is no statement of Python", at),
  leave: (_, __, at) => refuse("a block is no statement of Python", at),
  function: (run, scope, at) => {
    define(run, scope, at, () => functionOf(run, scope, at.declaredName ?? at.name, at.parameters, at.body, at));
  },
  class: (run, scope, at) => define(run, scope, at, () => classOf(run, scope, at)),
  typeAlias: (run, scope, at) =>
    bind(run, scope, at.name, declareAlias(run, scope, at.declaredName ?? at.name, at.typeParameters ?? [], at.value)),
  from: runFrom,
  import: runImport,
  global: (_, scope, { names }) => {
    for (const name of names) scope.globals.add(name);
  },
  nonlocal: (_, scope, at) => {
    for (const name of at.names) {
      if (!scope.outer?.capture(name)) refuse(`no binding for nonlocal '${name}' found`, at);
      scope.nonlocals.add(name);
    }
  },
  pass: () => {},
  future: (run, scope, at) => runFrom(run, scope, { ...at, kind: "from", module: "__future__" }),
  declaration: recordAnnotation,
  expression: (run, scope, { value }) => {
    const interactive = scope.code?.sourceMode === "single";
    const given = evaluate(run, scope, value, !run.live && !interactive);
    if (interactive) run.callMethod(run.importModule("sys", value), "displayhook", [given], value);
    else run.live?.show(scope, given, value);
  },
  assign: (run, scope, stmt) => {
    const given = evaluate(run, scope, stmt.value);
    for (const each of [stmt.target, ...(stmt.also ?? [])]) assign(run, scope, each, given);
    if (stmt.annotation) recordAnnotation(run, scope, stmt);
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
  const base = run.operands?.length ?? 0;
  let current: Statement | undefined;
  const previous = scope.statement;
  const entered = run.frames.at(-1) !== scope;
  if (entered) {
    prepareAnnotations(run, scope, statements);
    run.frames.push(scope);
  }
  try {
    if (entered && run.trace && typeof scope.running === "object")
      run.trace(scope, scope.running.callee.definition, "call");
    for (const [index, statement] of statements.entries()) {
      scope.statement = current = statement;
      if (run.operands) run.operands.length = base;
      run.residual.position = run.lineOf(scope, statement);
      if (
        (run.monitorLine || run.trace) &&
        (index ? statements[index - 1] : previous)?.position.line !== statement.position.line
      ) {
        run.monitorLine?.(scope, statement);
        run.trace?.(scope, statement, "line");
      }
      if (statement.kind in CONTROL) {
        const end = (CONTROL[statement.kind as keyof typeof CONTROL] as Run<Statement["kind"], Completion>)(
          run,
          scope,
          statement,
        );
        if (end) {
          const result = resumed(
            run,
            end,
            "end",
            () => runStatements(run, scope, statements.slice(index + 1)),
            statement,
          );
          if (entered && run.trace && typeof result === "object") run.trace(scope, statement, "return", result.value);
          return result;
        }
      } else (EFFECT[statement.kind as keyof typeof EFFECT] as Run<Statement["kind"], void>)(run, scope, statement);
      if (run.finalizers?.size || run.weakCallbacks?.size) {
        if (run.operands) run.operands.length = base;
        finalizeInstances(run, statement);
        deliverCallbacks(run, statement);
      }
    }
    if (entered && current) run.trace?.(scope, current, "return");
    return undefined;
  } catch (error) {
    if (error instanceof Raised && current) {
      if (crossedFrame(error, scope, current)) run.trace?.(scope, current, "exception", error);
      if (entered) run.trace?.(scope, current, "return");
    }
    throw error;
  } finally {
    scope.statement = previous;
    if (entered) run.frames.pop();
    if (run.operands) run.operands.length = base;
  }
}

const bind = (run: Evaluator, scope: Scope, name: string, value: Value): void => scope.assign(run.heap, name, value);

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
export function changedInPlace(
  run: Evaluator,
  operator: ArithmeticOperator,
  old: Value,
  value: Value,
  at: Node,
): Value | undefined {
  if (isSetOperation(operator)) {
    const target = setPayload(old),
      source = setPayload(value);
    if (target.kind === "set" && isSet(source)) {
      if (old.kind === "instance" && old.type.find("__i" + SPECIAL[operator] + "__"))
        return run.special(old, "__i" + SPECIAL[operator] + "__", [value], at);
      setOperation(run, target, operator, [source], at, true);
      return old;
    }
  }
  if (old.kind === "dict" && operator === "|") {
    run.callMethod(old, "update", [value], at);
    return old;
  }
  if (old.kind === "bytearray" && (operator === "+" || operator === "*")) {
    const result = operated(run, operator, old, value, at, `${operator}=`);
    if (result.kind !== "bytearray") return result;
    old.replace(run, result.value, at);
    return old;
  }
  if (old.kind !== "list") return run.special(old, `__i${SPECIAL[operator]}__`, [value], at);
  if (operator === "+") run.callMethod(old, "extend", [value], at);
  else {
    const { content } = operated(run, operator, old, value, at, `${operator}=`) as ListObject;
    run.heap.set(old.cells, "items", content);
  }
  return old;
}

/** Nested managers protect the assignment and all subsequent __enter__ calls. */
function guarded(run: Evaluator, scope: Scope, at: StatementOf<"with">, index: number): Completion {
  const item = at.items[index];
  if (!item) return runStatements(run, scope, at.body);
  const { context, target } = item;
  const value = evaluate(run, scope, context);
  const { exit, enter } = contextMethods(run, value, context);
  const entered = run.call(enter, { values: [], keywords: new Map() }, context);
  const leave = (values: Value[]) => run.call(exit, { values, keywords: new Map() }, context);
  const body = () => {
    if (target) assign(run, scope, target, entered);
    return guarded(run, scope, at, index + 1);
  };
  let end: Completion;
  try {
    if (value.kind === "instance" && value.type.isFromLibrary) end = body();
    else {
      const result = contained(run, body, "a 'with' whose code may raise an exception is not supported", at);
      if (result.raised) throw result.raised;
      end = result.end;
    }
  } catch (error) {
    if (!(error instanceof Raised)) throw error;
    const exception = exceptionOf(run, error);
    return whileHandling(run, error, () => {
      const values: Value[] = [exception.type, exception, tracebackOf(run, error, exception, scope)];
      if (isKnownTrue(run, leave(values), at)) return undefined;
      throw error;
    });
  }
  leave([NONE, NONE, NONE]);
  return end;
}
