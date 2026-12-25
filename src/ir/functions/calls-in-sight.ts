// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8886, #8968, #9065) The functions all of whose calls the source spells, and what those pass for a parameter. */
import { hasDynamicScope, identifierValueSymbol, isNonReferenceName } from "../../shared/binding-writes.js";
import { aliasedSymbol } from "../../shared/aliased-symbol.js";
import { hidesNameByBlockFunction } from "../../shared/annexb-block-functions.js";
import { readsAmbientThisGlobal } from "../../shared/body-references-own-this.js";
import { sourceMayTakeScriptFunction } from "../../shared/intrinsic-prototype-writes.js";
import { forEachChild, ts } from "../../ts-api.js";
import { ambiguousDeclarations } from "../analysis/object-flow/source-index.js";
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
  const scripts = sources.filter((source) => !ts.isExternalModule(source));
  // A direct eval may call any function of its module, and a name that the checker takes for another may pass anything.
  if (sources.some(hasDynamicScope) || scripts.some((script) => misreadsBlockFunction(checker, script))) return calls;
  const names = new Set<string>();
  const areExportsNamed = entry !== undefined && !sources.some(readsWholeModule);
  for (const source of sources) {
    const isScript = scripts.includes(source);
    const ambiguous = ambiguousDeclarations(source, isScript);
    for (const statement of source.statements) {
      if (ts.isImportDeclaration(statement)) renamedImports(statement).forEach((name) => names.add(name));
      if (!isClosedFunction(statement) || callReadsBinding(checker, statement)) continue;
      if (statement.parameters.some((parameter) => ambiguous.has(parameter))) continue;
      if (isScript && !isClosedInScript(statement, sources)) continue;
      if (statement.modifiers?.length && (!areExportsNamed || source === entry)) continue;
      calls.set(statement, []);
      names.add(statement.name.text);
    }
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
export function lazyCallsInSight(...program: Parameters<typeof callsInSight>): () => CallsInSight {
  let calls: CallsInSight | undefined;
  return () => (calls ??= callsInSight(...program));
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

/** Reads every export of a module at once: `import * as m`, `export * from`, `import()`, `require()`. */
function readsWholeModule(node: ts.Node): boolean {
  return (
    ts.isNamespaceImport(node) ||
    (ts.isExportDeclaration(node) && (!node.exportClause || ts.isNamespaceExport(node.exportClause))) ||
    isImportCall(node) ||
    (ts.isIdentifier(node) && node.text === "require") ||
    forEachChild(node, readsWholeModule) === true
  );
}

/** The local names in `import { f as g }`. */
function renamedImports({ importClause }: ts.ImportDeclaration): readonly string[] {
  const bindings = importClause?.namedBindings;
  if (!bindings || !ts.isNamedImports(bindings)) return [];
  return bindings.elements.filter(({ propertyName }) => propertyName).map(({ name }) => name.text);
}

/** A function with no entry but its parameters. */
function isClosedFunction(statement: ts.Statement): statement is NamedFunction {
  return (
    ts.isFunctionDeclaration(statement) &&
    statement.name !== undefined &&
    statement.body !== undefined &&
    (statement.modifiers?.every(({ kind }) => kind === ts.SyntaxKind.ExportKeyword) ?? true) &&
    statement.asteriskToken === undefined &&
    // The arguments behind a rest parameter are read by the entry's count, which every parameter then shares.
    !statement.parameters.some(({ dotDotDotToken }) => dotDotDotToken) &&
    !readsArguments(statement)
  );
}

/**
 * (#9417) A script's function is a property of the global object, too. One that reads its `this` is called through its
 * value there, also in strict code, and a value takes no typed parameter.
 */
function isClosedInScript(fn: NamedFunction, sources: readonly ts.SourceFile[]): boolean {
  return !readsAmbientThisGlobal(fn) && !sources.some((source) => sourceMayTakeScriptFunction(source, fn.name.text));
}

const misreadsBlockFunction = (checker: ts.TypeChecker, script: ts.SourceFile): boolean =>
  hidesNameByBlockFunction(
    script,
    (name, varScope) => checker.resolveName(name, varScope, ts.SymbolFlags.Value, false) !== undefined,
  );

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
