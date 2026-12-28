// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8886, #8968, #9065) The functions all of whose calls the source spells, and what those pass for a parameter. */
import { isNonPropertyIdentifier } from "../../shared/identifier-positions.js";
import { hasDynamicScope, identifierValueSymbol, isNonReferenceName } from "../../shared/binding-writes.js";
import { aliasedSymbol, exportedValues } from "../../shared/aliased-symbol.js";
import { hidesNameByBlockFunction } from "../../shared/annexb-block-functions.js";
import { readsAmbientThisGlobal } from "../../shared/body-references-own-this.js";
import { sourceMayTakeScriptFunction, sourceNamesMember } from "../../shared/intrinsic-prototype-writes.js";
import { forEachChild, ts } from "../../ts-api.js";
import { ambiguousDeclarations } from "../analysis/object-flow/source-index.js";
import { isAsyncFunction } from "../async/generator-selection.js";
import { isImportCall } from "../modules/dynamic-imports.js";
import { callReadsBinding } from "../modules/module-binding-script-var.js";
import { leavesBuiltIns } from "../realm-library/program-parts.js";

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
  // (#9270) Without it, a function that any module exports may have other callers.
  const calledFromOutside = entry && !sources.some(readsAnyModule) ? openExports(checker, sources, entry) : undefined;
  const isOpen = (fn: NamedFunction): boolean => calledFromOutside?.has(fn) ?? (fn.modifiers?.length ?? 0) > 0;
  for (const source of sources) {
    const isScript = scripts.includes(source);
    const ambiguous = ambiguousDeclarations(source, isScript);
    for (const statement of source.statements) {
      renamed(statement).forEach((name) => names.add(name));
      if (!isClosedFunction(statement) || callReadsBinding(checker, statement) || isOpen(statement)) continue;
      if (statement.parameters.some((parameter) => ambiguous.has(parameter))) continue;
      if (isScript && !isClosedInScript(statement, sources)) continue;
      calls.set(statement, []);
      names.add(statement.name.text);
    }
  }
  const visit = (node: ts.Node): void => {
    if (calledFromOutside && passesNamesOn(node)) return;
    if (isNonPropertyIdentifier(node) && names.has(node.text)) {
      const declaration = declarationRead(checker, node);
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

/** The declaration of the value `name` reads, in the module that has it. */
export function declarationRead(checker: ts.TypeChecker, name: ts.Identifier): ts.Declaration | undefined {
  const symbol = identifierValueSymbol(checker, name);
  return symbol && aliasedSymbol(checker, symbol)?.valueDeclaration;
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

/** What the host reads from `entry`, and code from a module it takes as an object: `import * as m`, `export * as m`. */
function openExports(
  checker: ts.TypeChecker,
  sources: readonly ts.SourceFile[],
  entry: ts.SourceFile,
): ReadonlySet<ts.Declaration> {
  const objects = sources.flatMap(({ statements }) => statements.flatMap((statement) => objectModule(statement) ?? []));
  const modules = [...objects, entry].map((module) => checker.getSymbolAtLocation(module));
  return new Set(modules.flatMap((module) => exportedValues(checker, module).map(([, declaration]) => declaration)));
}

/** The text of the module that `statement` takes as an object. The object's own name may be a text without a symbol. */
function objectModule(statement: ts.Statement): ts.Expression | undefined {
  if (ts.isExportDeclaration(statement))
    return statement.exportClause && ts.isNamespaceExport(statement.exportClause)
      ? statement.moduleSpecifier
      : undefined;
  if (!ts.isImportDeclaration(statement)) return undefined;
  const bindings = statement.importClause?.namedBindings;
  return bindings && ts.isNamespaceImport(bindings) ? statement.moduleSpecifier : undefined;
}

/** `import()` and `require()` read the exports of a module that no name says. */
function readsAnyModule(node: ts.Node): boolean {
  return (
    isImportCall(node) ||
    (ts.isIdentifier(node) && node.text === "require") ||
    forEachChild(node, readsAnyModule) === true
  );
}

/** An import or an export of names: those who call them are elsewhere. */
const passesNamesOn = (node: ts.Node): boolean =>
  ts.isImportDeclaration(node) ||
  ts.isExportDeclaration(node) ||
  (ts.isExportAssignment(node) && ts.isIdentifier(node.expression));

/** The names that `import f, { g as h }` and `export { f as g }` add. */
function renamed(statement: ts.Statement): readonly string[] {
  const added = (specifiers: ts.NodeArray<ts.ImportSpecifier | ts.ExportSpecifier>): string[] =>
    specifiers.filter(({ propertyName }) => propertyName).map(({ name }) => name.text);
  if (ts.isExportDeclaration(statement)) {
    const { exportClause } = statement;
    return exportClause && ts.isNamedExports(exportClause) ? added(exportClause.elements) : [];
  }
  if (!ts.isImportDeclaration(statement)) return [];
  const { name: byDefault, namedBindings } = statement.importClause ?? {};
  const names = namedBindings && ts.isNamedImports(namedBindings) ? added(namedBindings.elements) : [];
  return byDefault ? [byDefault.text, ...names] : names;
}

/** A function with no entry but its parameters. */
function isClosedFunction(statement: ts.Statement): statement is NamedFunction {
  return (
    ts.isFunctionDeclaration(statement) &&
    statement.name !== undefined &&
    statement.body !== undefined &&
    !isAsyncFunction(statement) &&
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
  return !readsAmbientThisGlobal(fn) && !sources.some((source) => mayTake(source, fn.name.text));
}

/** (#10137) A library with a stored proof takes only what it names. */
const mayTake = (source: ts.SourceFile, name: string): boolean =>
  leavesBuiltIns(source) ? sourceNamesMember(source, name) : sourceMayTakeScriptFunction(source, name);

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
