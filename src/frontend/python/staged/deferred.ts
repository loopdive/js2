// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Deferred annotation evaluation in the defining namespace. */
import { unpack } from "./targets.js";
import { ANNOTATIONS } from "../future.js";
import { annotationExpression } from "../annotation-expressions.js";
import { refuse } from "../diagnostics.js";
import type { Annotation, Expression, Node, Statement, StatementOf } from "../syntax.js";
import { eachStatement } from "../names.js";
import type { Scope } from "./scope.js";
import type { Evaluator } from "./evaluator.js";
import { raise, Raised } from "./errors.js";
import { evaluate } from "./expressions.js";
import { quoted } from "./text.js";
import {
  type ClassObject,
  type ModuleObject,
  type FunctionObject,
  DictObject,
  NONE,
  str,
  type Value,
} from "./values.js";

type Owner = ClassObject | FunctionObject;
export function* classFields(body: readonly Statement[]): Generator<[string, Annotation]> {
  for (const stmt of body)
    if ((stmt.kind === "assign" || stmt.kind === "declaration") && stmt.target.kind === "name" && stmt.annotation)
      yield [stmt.target.name, stmt.annotation];
}

function* annotations(owner: Owner): Generator<[string, Annotation]> {
  if (owner.kind === "class") return yield* classFields(owner.definition?.body ?? []);
  for (const p of owner.parameters) if (p.annotation) yield [p.name, p.annotation];
  if ("returns" in owner.definition && owner.definition.returns) yield ["return", owner.definition.returns];
}

function tupleContents(elements: readonly Expression[]): string {
  return elements.map(spelling).join(", ") + (elements.length === 1 ? "," : "");
}

function spelling(expr: Expression): string {
  switch (expr.kind) {
    case "name":
      return expr.name;
    case "none":
      return "None";
    case "str":
      return quoted(expr.value);
    case "ellipsis":
      return "...";
    case "int":
      return expr.text ?? String(expr.value);
    case "starred":
      return "*" + spelling(expr.value);
    case "attribute":
      return spelling(expr.object) + "." + expr.name;
    case "list":
      return "[" + expr.elements.map(spelling).join(", ") + "]";
    case "tuple":
      return "(" + tupleContents(expr.elements) + ")";
    case "index": {
      const index = expr.index;
      const key = index.kind === "tuple" && index.elements.length ? tupleContents(index.elements) : spelling(index);
      return spelling(expr.object) + "[" + key + "]";
    }
    case "arithmetic":
      if (expr.operator === "|") return spelling(expr.left) + " | " + spelling(expr.right);
  }
  return refuse("cannot stringify this annotation", expr);
}
/** Under future annotations the module/class dictionary exists before the
 * first statement. Only executed simple targets contribute entries. */
export function prepareAnnotations(run: Evaluator, scope: Scope, body: readonly Statement[]): void {
  if (
    !(scope.module.futureFlags & ANNOTATIONS) ||
    typeof scope.running === "object" ||
    scope.cells.has("__annotations__")
  )
    return;
  let needed = false;
  eachStatement(body, (stmt) => {
    if (stmt.kind === "declaration" || (stmt.kind === "assign" && stmt.annotation)) needed = true;
  });
  if (needed) run.heap.set(scope.cells, "__annotations__", new DictObject());
}

// Module declarations take effect only when their statement runs. A new
// immutable head also makes a heap rollback restore the prior provider.
interface Field {
  readonly entry: [string, Annotation];
  readonly previous?: Field;
  readonly moduleName: Value;
}
const moduleFields = new WeakMap<Value, Field>();

export function annotationMetadata(fn: Value, name: string): Value | undefined {
  const field = moduleFields.get(fn);
  if (field && name === "__doc__") return NONE;
  if (name === "__module__") return field?.moduleName;
}

function recordField(run: Evaluator, scope: Scope, entry: Field["entry"]): void {
  const owner = scope.module.source;
  if (scope !== scope.module || owner?.kind !== "module") return;
  const old = owner.cells.get("__annotate__");
  const head: Field = {
    entry,
    previous: old && moduleFields.get(old),
    moduleName: owner.cells.get("__name__") ?? str(owner.name),
  };
  let implementation: Value | undefined;
  const fn: Value = {
    kind: "builtin",
    name: "__annotate__",
    call(args, at) {
      if (!implementation) {
        const entries: Field["entry"][] = [];
        for (let field: Field | undefined = head; field; field = field.previous) entries.push(field.entry);
        implementation = provider(run, scope, owner, entries.reverse());
        if (implementation === NONE) return refuse("module annotation is unavailable", at);
      }
      return run.call(implementation, args, at);
    },
  };
  moduleFields.set(fn, head);
  run.heap.set(owner.cells, "__annotate__", fn);
}

export function recordAnnotation(
  run: Evaluator,
  scope: Scope,
  stmt: StatementOf<"declaration"> | StatementOf<"assign">,
): void {
  if (!stmt.annotation || typeof scope.running === "object" || stmt.target.kind !== "name") return;
  if (!(scope.module.futureFlags & ANNOTATIONS)) {
    recordField(run, scope, [stmt.target.name, stmt.annotation]);
    return;
  }
  const dict = scope.cells.get("__annotations__");
  if (!dict) raise("NameError", "name '__annotations__' is not defined", stmt);
  if (dict.kind !== "dict") refuse("a custom annotation mapping is not supported", stmt);
  const expr = annotationExpression(stmt.annotation);
  if (!expr) refuse("the annotation spelling is unavailable", stmt);
  run.heap.set(dict.cells, stmt.target.name, str(spelling(expr)));
}

function resolve(run: Evaluator, scope: Scope | undefined, owner: Value, expr: Expression, format: number): Value {
  if (format === 4) return str(expr.kind === "str" ? expr.value : spelling(expr));
  if (!scope) return refuse("annotation scope is unavailable", expr);
  try {
    if (expr.kind === "starred") return unpack(run, evaluate(run, scope, expr.value), expr, 1, false)[0]!;
    return evaluate(run, scope, expr);
  } catch (error) {
    if (format !== 3 || !(error instanceof Raised) || error.exception !== "NameError") throw error;
    const library = run.importModule("annotationlib", expr);
    const ref = library.cells.get("ForwardRef")!;
    // The evaluator supplies FORWARDREF directly. Preserve the owner passed
    // to annotationlib even when a new class reuses the original __annotate__.
    const caller = run.frames.at(-1);
    const supplied =
      typeof caller?.running === "object" && caller.running.callee === library.cells.get("call_annotate_function")
        ? caller.cells.get("owner")
        : undefined;
    return run.call(
      ref,
      {
        values: [str(spelling(expr))],
        keywords: new Map<string, Value>([
          ["owner", supplied ?? owner],
          ["module", scope.module.cells.get("__name__") ?? NONE],
        ]),
      },
      expr,
    );
  }
}

export function annotationProvider(run: Evaluator, owner: Owner): Value {
  const props = owner.kind === "class" ? owner.cells : owner.properties;
  const known = props.get("__annotate__");
  if (known) return known;
  const scope = owner.kind === "class" ? owner.annotationScope : owner.scope;
  const fn = provider(run, scope, owner, annotations(owner));
  if (fn !== NONE) run.heap.set(props, "__annotate__", fn);
  return fn;
}

/** A metaclass can consume the deferred annotations before there is a class. */
export function namespaceAnnotations(run: Evaluator, frame: Scope, body: readonly Statement[]): void {
  const fn = provider(run, frame, NONE, classFields(body));
  if (fn !== NONE) frame.assign(run.heap, "__annotate_func__", fn);
}

function provider(
  run: Evaluator,
  scope: Scope | undefined,
  owner: Value,
  entries: Iterable<[string, Annotation]>,
): Value {
  const postponed = scope && scope.module.futureFlags & ANNOTATIONS;
  if (postponed && owner.kind !== "function") return NONE;
  const fields: [string, Expression][] = [];
  for (const [key, ann] of entries) {
    const expr = annotationExpression(ann);
    if (expr) fields.push([key, expr]);
  }
  if (!fields.length) return NONE;
  return {
    kind: "builtin",
    name: "__annotate__",
    call: ({ values, keywords }, at) => {
      if (values.length !== 1 || keywords.size) return raise("TypeError", "__annotate__() takes one argument", at);
      const v = values[0]!;
      const fmt = v.kind === "instance" ? v.scalarValue : v;
      if (fmt?.kind !== "int" || (postponed ? fmt.value > 2 : ![1, 3, 4].includes(fmt.value)))
        return raise("NotImplementedError", "", at);
      const result = new DictObject();
      for (const [key, expr] of fields)
        result.cells.set(key, postponed ? str(spelling(expr)) : resolve(run, scope, owner, expr, fmt.value));
      return result;
    },
  };
}
export function annotationsOf(run: Evaluator, owner: Owner | ModuleObject, at: Node): Value {
  const props = owner.kind === "function" ? owner.properties : owner.cells;
  const cached = props.get("__annotations__");
  if (cached) return cached;
  const provider = owner.kind === "module" ? (props.get("__annotate__") ?? NONE) : annotationProvider(run, owner);
  const result =
    provider.kind === "none"
      ? new DictObject()
      : run.call(provider, { values: [{ kind: "int", value: 1 }], keywords: new Map() }, at);
  if (result.kind !== "dict") return raise("TypeError", "__annotate__ returned a non-dict", at);
  run.heap.set(props, "__annotations__", result);
  return result;
}
