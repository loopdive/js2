// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8886, #8968) The functions all of whose calls the source spells, and what those pass for a parameter. */
import { hasDynamicScope, identifierValueSymbol, isNonReferenceName } from "../../shared/binding-writes.js";
import { aliasedSymbol } from "../../shared/aliased-symbol.js";
import { forEachChild, ts } from "../../ts-api.js";
import { callReadsBinding } from "../modules/module-binding-script-var.js";

export type NamedFunction = ts.FunctionDeclaration & { readonly name: ts.Identifier; readonly body: ts.Block };

/** The calls of each function, by its declaration. */
export type CallsInSight = ReadonlyMap<ts.Declaration, readonly ts.CallExpression[]>;

/** The calls of each function of `sources` that is only ever called by its name. */
export function callsInSight(checker: ts.TypeChecker, sources: readonly ts.SourceFile[]): CallsInSight {
  const calls = new Map<ts.Declaration, ts.CallExpression[]>();
  // A direct eval may call any function of its module.
  if (sources.some(hasDynamicScope)) return calls;
  const names = new Set<string>();
  for (const source of sources)
    for (const statement of source.statements)
      if (isClosedFunction(statement) && !callReadsBinding(checker, statement)) {
        calls.set(statement, []);
        names.add(statement.name.text);
      }
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && names.has(node.text)) {
      const symbol = identifierValueSymbol(checker, node);
      const declaration = symbol && aliasedSymbol(checker, symbol)?.valueDeclaration;
      const known = declaration && calls.get(declaration);
      if (known && (declaration as NamedFunction).name !== node) {
        const call = node.parent;
        if (ts.isCallExpression(call) && call.expression === node && !call.questionDotToken) known.push(call);
        else calls.delete(declaration);
      }
    }
    forEachChild(node, visit);
  };
  if (calls.size > 0) sources.forEach((source) => visit(source));
  return calls;
}

/** The same, looked for when first asked. */
export function lazyCallsInSight(checker: ts.TypeChecker, sources: readonly ts.SourceFile[]): () => CallsInSight {
  let calls: CallsInSight | undefined;
  return () => (calls ??= callsInSight(checker, sources));
}

/** The function `call` calls, if all of its calls are in sight. */
export function calledFunction(
  { expression }: ts.CallExpression,
  calls: CallsInSight,
  declarationOf: (name: ts.Identifier) => ts.Declaration | undefined,
): NamedFunction | undefined {
  const callee = ts.isIdentifier(expression) ? declarationOf(expression) : undefined;
  return callee && calls.has(callee) ? (callee as NamedFunction) : undefined;
}

/** A module's own function: no script global another script calls, no export, and no entry but its parameters. */
function isClosedFunction(statement: ts.Statement): statement is NamedFunction {
  return (
    ts.isFunctionDeclaration(statement) &&
    statement.name !== undefined &&
    statement.body !== undefined &&
    ts.isExternalModule(statement.getSourceFile()) &&
    !statement.modifiers?.length &&
    statement.asteriskToken === undefined &&
    // The arguments behind a rest parameter are read by the entry's count, which every parameter then shares.
    !statement.parameters.some(({ dotDotDotToken }) => dotDotDotToken) &&
    !readsArguments(statement)
  );
}

function readsArguments(node: ts.Node): boolean {
  return (
    (ts.isIdentifier(node) && node.text === "arguments" && !isNonReferenceName(node)) ||
    forEachChild(node, readsArguments) === true
  );
}

/** The arguments every call passes for `parameter`, or `undefined` where one passes none or spreads an array. */
export function passedArguments(
  parameter: ts.ParameterDeclaration,
  calls: CallsInSight,
): readonly ts.Expression[] | undefined {
  const { parent: fn, initializer } = parameter;
  const known = initializer ? undefined : calls.get(fn);
  return known?.length ? argumentsAt((fn as NamedFunction).parameters.indexOf(parameter), known) : undefined;
}

/** The argument each of `calls` passes at `index`, or `undefined` where one passes none or spreads an array. */
export function argumentsAt(
  index: number,
  calls: readonly (ts.CallExpression | ts.NewExpression)[],
): readonly ts.Expression[] | undefined {
  const isPassed = (args: readonly ts.Expression[]): boolean => index < args.length && !args.some(ts.isSpreadElement);
  const passes = calls.map((call) => call.arguments ?? []);
  return passes.every(isPassed) ? passes.map((args) => args[index]!) : undefined;
}
