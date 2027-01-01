// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Discover request arguments passed to exported functions after all consumers are known. */
import { ts } from "../../ts-api.js";
import { exportedBindings, importedBindings, type ModuleConsumers } from "../commonjs/cjs-loader-bindings.js";
import { localFunctions, requestReceiver } from "../commonjs/cjs-request-builders.js";
import { addArguments } from "../commonjs/cjs-created-methods.js";
import { requestValues, type RequestContext } from "../commonjs/cjs-request-values.js";
import { hasModifier } from "../../resolve/module-specifiers.js";

export type ImportChoices = ReadonlyMap<string, ReadonlyMap<number, readonly string[]>>;

function exportedFunctions(source: ts.SourceFile, commonJs: boolean) {
  const functions = exportedBindings(source, commonJs, (value) => {
    const candidates = [...localFunctions(value)];
    if (candidates.length) return candidates;
  });
  for (const statement of source.statements) {
    if (!ts.isFunctionDeclaration(statement) || !statement.body || !hasModifier(statement, ts.SyntaxKind.ExportKeyword))
      continue;
    const name = hasModifier(statement, ts.SyntaxKind.DefaultKeyword) ? "default" : statement.name?.text;
    if (name) functions.set(name, [statement]);
  }
  return functions;
}

function recordInputs(source: ts.SourceFile, commonJs: boolean, consumers: ModuleConsumers) {
  const inputs = new Map<ts.ParameterDeclaration, ts.Expression[]>();
  consumers.collect(source.fileName, exportedFunctions(source, commonJs), (caller, cjs, from) => {
    const binding = importedBindings(caller, cjs, from);
    const read = (value: ts.Expression) => {
      const ref = requestReceiver(value);
      if (ref) return binding(ref.object, ref.key);
    };
    function visit(node: ts.Node): void {
      if (ts.isCallExpression(node)) for (const fn of read(node.expression) ?? []) addArguments(inputs, fn, node);
      ts.forEachChild(node, visit);
    }
    visit(caller);
    return exportedBindings(caller, cjs, read, from);
  });
  return inputs;
}

/** Preserve the argument position from the original source. Never execute
 * a caller or move the dynamic import into the importing module. */
export function importArguments(
  pending: Map<ts.SourceFile, ts.Expression[]>,
  consumers: ModuleConsumers,
  context: RequestContext,
  previous?: ImportChoices,
) {
  let next: Map<string, ReadonlyMap<number, readonly string[]>> | undefined;
  for (const [source, args] of pending) {
    const file = source.fileName;
    const owner = consumers.files.get(file);
    if (!owner) continue;
    const inputs = recordInputs(source, owner.startsAsCommonJs, consumers);
    if (!inputs.size) continue;
    const choices = new Map(previous?.get(file));
    for (const arg of args) {
      const ids = requestValues(arg, { ...context, inputs });
      if (ids?.length) choices.set(arg.pos, ids);
    }
    if (choices.size > (previous?.get(file)?.size ?? 0)) (next ??= new Map(previous)).set(file, choices);
  }
  return next;
}
