// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A created require and its lookup functions keep their parent when passed by value. */
import { lexicalVariableDeclarationOf, unwrittenBindingOf } from "../../ir/analysis/ast-scope.js";
import { ts } from "../../ts-api.js";
import { localFunctions, requestReceiver, type Builder } from "./cjs-request-builders.js";
import { REQUEST_LIMIT } from "./cjs-request-data.js";

type Kind = "load" | "resolve" | "paths";
export type Method<T> = { bases: T[]; kind: Kind };

/** Keep arguments tied to their declaration even when two helpers use
 * the same parameter spelling. Retain one overflow item to signal a miss. */
export function addArguments(
  values: Map<ts.ParameterDeclaration, ts.Expression[]>,
  fn: Builder,
  call: ts.CallExpression,
) {
  for (const [i, arg] of call.arguments.entries()) {
    const param = fn.parameters[i];
    if (!param || ts.isSpreadElement(arg) || param.dotDotDotToken) break;
    if (!ts.isIdentifier(param.name)) continue;
    const row = values.get(param) ?? [];
    if (row.length <= REQUEST_LIMIT) row.push(arg);
    values.set(param, row);
  }
}

function argumentsByParameter(uses: readonly ts.CallExpression[]) {
  const values = new Map<ts.ParameterDeclaration, ts.Expression[]>();
  for (const call of uses) for (const fn of localFunctions(call.expression)) addArguments(values, fn, call);
  return values;
}

/** Collect candidates only. Runtime dispatch checks the name against the
 * actual function's links. Never substitute the result of a particular call. */
export function createdMethods<T>(
  calls: ReadonlyMap<ts.CallExpression, T[]>,
  uses: readonly ts.CallExpression[],
  inherited?: (object: ts.Expression, key?: string) => Method<T> | undefined,
) {
  let inputs: ReturnType<typeof argumentsByParameter> | undefined;
  const forwarded = new Set<ts.ParameterDeclaration>();
  function collect(node: ts.Expression, seen: Set<ts.Node>): Method<T> | undefined {
    if (seen.size >= REQUEST_LIMIT || seen.has(node)) return;
    seen.add(node);
    const ref = requestReceiver(node);
    if (!ref) return;
    const { object, key } = ref;
    const external = inherited?.(object, key);
    if (external) return external;
    if (key !== undefined) {
      if (key !== "resolve" && key !== "paths") return;
      const owner = collect(object, seen);
      if (owner?.kind === (key === "resolve" ? "load" : "resolve")) return { bases: owner.bases, kind: key };
      return;
    }
    if (ts.isCallExpression(object)) {
      const bases = calls.get(object);
      if (bases?.length) return { bases, kind: "load" };
      return;
    }
    if (!ts.isIdentifier(object)) return;
    // A closure can read the binding after a later declaration runs.
    const decl = lexicalVariableDeclarationOf(object);
    if (decl && decl.parent.flags & ts.NodeFlags.Const && decl.initializer) return collect(decl.initializer, seen);
    const param = unwrittenBindingOf(object);
    if (!param || !ts.isParameter(param)) return;
    const args = (inputs ??= argumentsByParameter(uses)).get(param);
    if (!args || args.length > REQUEST_LIMIT) return;
    const bases = new Set<T>();
    let kind: Kind | undefined;
    for (const arg of args) {
      const ref = collect(arg, seen);
      if (!ref) continue;
      if (kind && ref.kind !== kind) return;
      kind = ref.kind;
      for (const base of ref.bases) bases.add(base);
      if (bases.size > REQUEST_LIMIT) return;
    }
    if (kind) {
      forwarded.add(param);
      return { bases: [...bases], kind };
    }
  }
  const methods = new Map<ts.CallExpression, Method<T>>();
  for (const call of uses) {
    const ref = collect(call.expression, new Set());
    if (ref) methods.set(call, ref);
  }
  return { methods, inputs, forwarded, reference: (node: ts.Expression) => collect(node, new Set()) };
}
