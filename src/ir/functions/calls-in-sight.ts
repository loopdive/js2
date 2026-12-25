// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8886, #8968, #9065) The functions all of whose calls the source spells, and what those pass for a parameter. */
import { hasDynamicScope, identifierValueSymbol, isNonReferenceName } from "../../shared/binding-writes.js";
import { aliasedSymbol } from "../../shared/aliased-symbol.js";
import { forEachChild, ts } from "../../ts-api.js";
import { isImportCall } from "../modules/dynamic-imports.js";
import { callReadsBinding } from "../modules/module-binding-script-var.js";

export type NamedFunction = ts.FunctionDeclaration & { readonly name: ts.Identifier; readonly body: ts.Block };

/** The calls of each function, by its declaration. */
export type CallsInSight = ReadonlyMap<ts.Declaration, readonly ts.CallExpression[]>;

/**
 * The calls of each function of `sources` that is only ever called by its name. (#9065) With the program's `entry`, whose
 * exports the host calls, that includes the functions the other modules export.
 */
export function callsInSight(
  checker: ts.TypeChecker,
  sources: readonly ts.SourceFile[],
  entry?: ts.SourceFile,
): CallsInSight {
  const calls = new Map<ts.Declaration, ts.CallExpression[]>();
  // A direct eval may call any function of its module.
  if (sources.some(hasDynamicScope)) return calls;
  const names = new Set<string>();
  const areExportsNamed = entry !== undefined && !sources.some(readsWholeModule);
  const hostCalled = areExportsNamed ? exportedDeclarations(checker, entry) : undefined;
  for (const source of sources)
    for (const statement of source.statements) {
      if (ts.isImportDeclaration(statement)) renamedImports(statement).forEach((name) => names.add(name));
      if (isDefaultExport(statement)) names.add("default");
      if (!isClosedFunction(statement) || callReadsBinding(checker, statement)) continue;
      if (statement.modifiers?.length && hostCalled?.has(statement) !== false) continue;
      calls.set(statement, []);
      names.add(statement.name.text);
    }
  const visit = (node: ts.Node): void => {
    if (areExportsNamed && ts.isImportDeclaration(node)) return;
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

/** What the names that `entry` exports stand for, also through an `export * from`. */
function exportedDeclarations(checker: ts.TypeChecker, entry: ts.SourceFile): ReadonlySet<ts.Declaration | undefined> {
  const module = checker.getSymbolAtLocation(entry);
  const exported = module ? checker.getExportsOfModule(module) : [];
  return new Set(exported.map((symbol) => aliasedSymbol(checker, symbol)?.valueDeclaration));
}

/** Reads every export of a module at once: `import * as m`, `export * as m from`, `import()`, `require()`. */
function readsWholeModule(node: ts.Node): boolean {
  return (
    ts.isNamespaceImport(node) ||
    ts.isNamespaceExport(node) ||
    isImportCall(node) ||
    (ts.isIdentifier(node) && node.text === "require") ||
    forEachChild(node, readsWholeModule) === true
  );
}

/** The local names in `import f, { g as h }`. */
function renamedImports({ importClause }: ts.ImportDeclaration): readonly string[] {
  const { name: byDefault, namedBindings } = importClause ?? {};
  const elements = namedBindings && ts.isNamedImports(namedBindings) ? namedBindings.elements : [];
  const renamed = elements.filter(({ propertyName }) => propertyName).map(({ name }) => name.text);
  return byDefault ? [byDefault.text, ...renamed] : renamed;
}

const isDefaultExport = (statement: ts.Statement): boolean =>
  ts.canHaveModifiers(statement) &&
  statement.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.DefaultKeyword) === true;

/** A module's own function: no script global another script calls, and no entry but its parameters. */
function isClosedFunction(statement: ts.Statement): statement is NamedFunction {
  return (
    ts.isFunctionDeclaration(statement) &&
    statement.name !== undefined &&
    statement.body !== undefined &&
    ts.isExternalModule(statement.getSourceFile()) &&
    !statement.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.AsyncKeyword) &&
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
  const index = (fn as NamedFunction).parameters.indexOf(parameter);
  const passes = calls.get(fn)?.map((call) => call.arguments);
  if (!passes?.length || initializer) return undefined;
  const isPassed = (args: readonly ts.Expression[]): boolean => index < args.length && !args.some(ts.isSpreadElement);
  return passes.every(isPassed) ? passes.map((args) => args[index]!) : undefined;
}
