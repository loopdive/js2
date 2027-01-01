// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A closure exposes the original bindings, including empty ones, in co_freevars order. */
import { eachStatement, expressionsIn, localNames, namesIn } from "../names.js";
import type { Expression, Parameter, Statement } from "../syntax.js";
import { Scope } from "./scope.js";
import {
  Cells,
  type ClosureCell,
  DictObject,
  type CodeObject,
  FunctionObject,
  NONE,
  tuple,
  type Value,
} from "./values.js";

/** A prepared class namespace must expose the same cell its methods capture. */
export function classCell(frame: Scope, body: readonly Statement[]): ClosureCell | undefined {
  let cell: ClosureCell | undefined;
  freeNames(body, [], true, () => {
    cell ??= frame.inside.capture("__class__");
  });
  return cell;
}

function freeNames(
  body: readonly Statement[],
  parameters: readonly Parameter[],
  isClass = false,
  onClassCell?: () => void,
): Set<string> {
  const local = new Set(localNames(body));
  for (const { name } of parameters) local.add(name);
  eachStatement(body, (stmt) => {
    if (stmt.kind === "global") for (const name of stmt.names) local.add(name);
  });
  const result = new Set<string>();
  const use = (name: string, bound: ReadonlySet<string>, nested = false): void => {
    // A method looks past the class namespace, except for its implicit __class__ cell.
    if (isClass && nested && name === "__class__") onClassCell?.();
    else if ((isClass && nested) || !bound.has(name)) result.add(name);
  };
  function visit(code: unknown, bound: ReadonlySet<string>): void {
    if (!code || typeof code !== "object") return;
    const node = code as Expression | Statement;
    switch (node.kind) {
      case "name":
        use(node.name, bound);
        if (node.name === "super") use("__class__", bound);
        return;
      case "nonlocal":
        for (const name of node.names) use(name, bound);
        return;
      case "typeAlias":
        visit(node.value, new Set([...bound, ...(node.typeParameters ?? []).map((p) => p.name)]));
        return;
      case "class":
        visit(node.decorators, bound);
        visit(node.bases, bound);
        visit(node.classKeywords, bound);
        for (const name of freeNames(node.body ?? [], [], true))
          if (!node.typeParameters?.some((p) => p.name === name)) use(name, bound, true);
        return;
      case "function":
      case "lambda": {
        if (node.kind === "function") visit(node.decorators, bound);
        for (const p of node.parameters) visit(p.standard, bound);
        const statements: readonly Statement[] =
          node.kind === "function" ? node.body : [{ kind: "return", value: node.body, position: node.position }];
        for (const name of freeNames(statements, node.parameters))
          if (node.kind === "lambda" || !node.typeParameters?.some((p) => p.name === name)) use(name, bound, true);
        return;
      }
      case "comprehension": {
        const inner = new Set(bound);
        for (const { target } of node.clauses) for (const name of namesIn(target)) inner.add(name);
        node.clauses.forEach(({ iterable, conditions }, i) => {
          visit(iterable, i ? inner : bound);
          visit(conditions, inner);
        });
        visit(node.key, inner);
        visit(node.element, inner);
        return;
      }
    }
    for (const [key, child] of Object.entries(code)) if (key !== "annotation") visit(child, bound);
  }
  visit(body, local);
  return result;
}

const codes = new WeakMap<object, CodeObject>();
const closures = new WeakMap<FunctionObject, { value: Value; captured: ClosureCell[]; code: CodeObject }>();

function closureOf(fn: FunctionObject) {
  const known = closures.get(fn);
  if (known) return known;
  const { name, body, parameters, definition, qualifiedName } = fn;
  let code = codes.get(definition);
  const captured: ClosureCell[] = [];
  if (!code || code.fileName !== fn.scope.module.fileName || code.futureFlags !== fn.scope.module.futureFlags) {
    const free = [...freeNames(body, parameters)].sort().filter((key) => fn.scope.capture(key));
    code = {
      kind: "code",
      futureFlags: fn.scope.module.futureFlags,
      name,
      qualifiedName,
      definition,
      parameters,
      body,
      free,
      fileName: fn.scope.module.fileName,
      sourceText: fn.scope.module.code?.sourceText,
    };
    codes.set(definition, code);
  }
  for (const key of code.free) captured.push(fn.scope.capture(key)!);
  const closure = { value: captured.length ? tuple(captured) : NONE, captured, code };
  closures.set(fn, closure);
  return closure;
}

export const closureTuple = (fn: FunctionObject): Value => closureOf(fn).value;
/** The same suspension bits used by co_flags and by line monitoring. */
export function suspensionFlags({ definition, body }: CodeObject): number {
  const asyncFn = "isAsync" in definition && definition.isAsync;
  const generator = expressionsIn(body, "yield").length > 0;
  return asyncFn ? (generator ? 512 : 128) : generator ? 32 : 0;
}

/** Looking for a monitored code object must not capture any new cells. */
export function existingCodeOf(fn: FunctionObject): CodeObject | undefined {
  const code = fn.properties.get("__code__");
  return code?.kind === "code" ? code : (closures.get(fn)?.code ?? codes.get(fn.definition));
}

export function codeOf(fn: FunctionObject): CodeObject {
  const code = fn.properties.get("__code__");
  return code?.kind === "code" ? code : closureOf(fn).code;
}

/** Code replacement changes the parameter list and free names, never the receiving globals or cells. */
export function forCall(fn: FunctionObject): FunctionObject {
  const code = fn.properties.get("__code__");
  if (code?.kind !== "code") return fn;
  const { captured } = closureOf(fn);
  const aliases = new Map(code.free.map((name, index) => [name, captured[index]!]));
  const module = fn.scope.module.withFlags(code.futureFlags);
  const outer = aliases.size ? new Scope(new Cells(), module, module, undefined, "", aliases) : module;
  const call = new FunctionObject(
    fn.name,
    code.parameters,
    fn.defaultsFor(code.parameters),
    code.body,
    outer,
    code.definition,
    fn.qualifiedName,
  );
  call.owner = fn.owner;
  return call;
}

export function localNamespace(scope: Scope): Value {
  if (typeof scope.running !== "object") return scope.locals;
  const snapshot = new Cells(scope.cells);
  const { code, captured } = closureOf(scope.running.callee);
  captured.forEach(({ key, bindings }, i) => {
    const value = bindings.get(key);
    if (value) snapshot.set(code.free[i]!, value);
  });
  return new DictObject("dict", snapshot);
}
