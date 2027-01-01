// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Discover request arguments passed to exported functions after all consumers are known. */
import { ts } from "../../ts-api.js";
import { exportedBindings, importedBindings, type ModuleConsumers } from "../commonjs/cjs-loader-bindings.js";
import { firstCallbackValues } from "../commonjs/cjs-request-data.js";
import { commonJsValues, localFunctions, requestReceiver } from "../commonjs/cjs-request-builders.js";
import { addArguments } from "../commonjs/cjs-created-methods.js";
import { requestValues, type RequestContext } from "../commonjs/cjs-request-values.js";
import { hasModifier } from "../../resolve/module-specifiers.js";

type Positions = ReadonlyMap<number, readonly string[]>;
export type ImportChoices = ReadonlyMap<string, ReadonlyMap<string, Positions>>;

function exportedFunctions(source: ts.SourceFile, commonJs: boolean) {
  const functions = exportedBindings(source, commonJs, (value) => {
    const candidates = [...localFunctions(value)];
    if (candidates.length) return candidates;
  });
  if (commonJs) {
    for (const [name, value] of commonJsValues(source))
      if (name && ts.isMethodDeclaration(value)) functions.set(name, [value]);
    return functions;
  }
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
      if (ts.isCallExpression(node)) {
        const direct = read(node.expression);
        if (direct) for (const fn of direct) addArguments(inputs, fn, node);
        else if (ts.isIdentifier(node.expression))
          for (const receiver of firstCallbackValues(node.expression) ?? [])
            for (const fn of read(receiver) ?? []) addArguments(inputs, fn, node);
      }
      ts.forEachChild(node, visit);
    }
    visit(caller);
    return exportedBindings(caller, cjs, read, from);
  });
  return inputs;
}

/** The import pass can rewrite a file before its CommonJS calls are scanned.
 * A position identifies the same argument only in the same version of the text. */
export class ForwardedRequests {
  private readonly pending = new Map<ts.SourceFile, Map<ts.Expression, RequestContext>>();
  constructor(private readonly known?: ImportChoices) {}

  lookup(arg: ts.Expression) {
    if (!this.known) return;
    const source = arg.getSourceFile();
    return this.known.get(source.fileName)?.get(source.text)?.get(arg.pos);
  }

  defer(arg: ts.Expression, context: RequestContext) {
    const source = arg.getSourceFile();
    const args = this.pending.get(source) ?? new Map();
    args.set(arg, context);
    this.pending.set(source, args);
  }

  collect(graph: () => ModuleConsumers) {
    if (!this.pending.size) return;
    const consumers = graph();
    let next: Map<string, ReadonlyMap<string, Positions>> | undefined;
    for (const [source, args] of this.pending) {
      const file = source.fileName;
      const owner = consumers.files.get(file);
      if (!owner) continue;
      const inputs = recordInputs(source, owner.startsAsCommonJs, consumers);
      if (!inputs.size) continue;
      const versions = new Map((next ?? this.known)?.get(file));
      const choices = new Map(versions.get(source.text));
      for (const [arg, context] of args) {
        const ids = requestValues(arg, { ...context, inputs, forwarded: undefined });
        if (ids?.length) choices.set(arg.pos, ids);
      }
      if (choices.size > (versions.get(source.text)?.size ?? 0)) {
        versions.set(source.text, choices);
        (next ??= new Map(this.known)).set(file, versions);
      }
    }
    return next;
  }
}
