// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { ts } from "../ts-api.js";

/**
 * (#8093) Export resolution over the program's own modules (§16.2.1.6.3 ResolveExport), the one answer the
 * call graph, the value-read census and the Prepared resolver ask for a namespace import's member. The TS checker
 * cannot be asked instead: for a name two `export *` provide it keeps the first, where the spec answers "ambiguous".
 */

/** A resolution that is no single binding of the program: ambiguous, a namespace binding, or outside the program. */
const REFUSED = Symbol("refused");
type Resolution = ts.Declaration | null | typeof REFUSED;

/** The program module `specifier` names, if it is one of `sourceFiles`. */
export function activeSourceFileForModule(
  checker: ts.TypeChecker,
  moduleSpecifier: ts.Expression | undefined,
  sourceFiles: ReadonlySet<ts.SourceFile>,
): ts.SourceFile | undefined {
  if (!moduleSpecifier) return undefined;
  let moduleSymbol: ts.Symbol | undefined;
  try {
    moduleSymbol = checker.getSymbolAtLocation(moduleSpecifier);
  } catch {
    return undefined;
  }
  return [moduleSymbol?.valueDeclaration, ...(moduleSymbol?.declarations ?? [])].find(
    (declaration): declaration is ts.SourceFile =>
      declaration !== undefined && ts.isSourceFile(declaration) && sourceFiles.has(declaration),
  );
}

/**
 * The declaration of the binding `ns.name` reads, for `ns` a namespace import of a program module: the binding's value
 * declaration (as the checker names it), or for `export default <expression>` its statement, which holds the
 * `*default*` binding. Undefined when the member resolves to no single binding of the program.
 */
export function namespaceMemberDeclaration(
  checker: ts.TypeChecker,
  sourceFiles: ReadonlySet<ts.SourceFile>,
  access: ts.PropertyAccessExpression,
): ts.Declaration | undefined {
  if (!ts.isIdentifier(access.expression) || !ts.isIdentifier(access.name)) return undefined;
  const namespace = checker.getSymbolAtLocation(access.expression)?.declarations?.find(ts.isNamespaceImport);
  const module = namespace && activeSourceFileForModule(checker, namespace.parent.parent.moduleSpecifier, sourceFiles);
  if (!module) return undefined;
  const resolution = resolveExport(checker, sourceFiles, module, access.name.text, new Set());
  return resolution === REFUSED ? undefined : (resolution ?? undefined);
}

function resolveExport(
  checker: ts.TypeChecker,
  sourceFiles: ReadonlySet<ts.SourceFile>,
  module: ts.SourceFile,
  name: string,
  resolveSet: Set<string>,
): Resolution {
  const key = `${module.fileName}\u0000${name}`;
  if (resolveSet.has(key)) return null; // a circular import request
  resolveSet.add(key);
  const resolveIn = (specifier: ts.Expression | undefined, importName: string): Resolution => {
    const target = activeSourceFileForModule(checker, specifier, sourceFiles);
    return target ? resolveExport(checker, sourceFiles, target, importName, resolveSet) : REFUSED;
  };
  for (const statement of module.statements) {
    const local = localExport(checker, statement, name, resolveIn);
    if (local !== null) return local;
  }
  if (name === "default") return null; // `export *` provides no default
  let starResolution: Resolution = null;
  for (const statement of module.statements) {
    if (!ts.isExportDeclaration(statement) || statement.isTypeOnly || statement.exportClause) continue;
    const resolution = resolveIn(statement.moduleSpecifier, name);
    if (resolution === REFUSED) return REFUSED;
    if (resolution === null) continue;
    if (starResolution !== null && starResolution !== resolution) return REFUSED; // ambiguous
    starResolution = resolution;
  }
  return starResolution;
}

/** `statement`'s own export entry of `name`, if it has one (§16.2.1.6.2's local and indirect export entries). */
function localExport(
  checker: ts.TypeChecker,
  statement: ts.Statement,
  name: string,
  resolveIn: (specifier: ts.Expression | undefined, importName: string) => Resolution,
): Resolution {
  if (ts.isExportAssignment(statement)) return !statement.isExportEquals && name === "default" ? statement : null;
  if (ts.isExportDeclaration(statement)) {
    if (statement.isTypeOnly || !statement.exportClause) return null;
    if (ts.isNamespaceExport(statement.exportClause)) return statement.exportClause.name.text === name ? REFUSED : null;
    const specifier = statement.exportClause.elements.find((element) => element.name.text === name);
    if (!specifier || specifier.isTypeOnly) return null;
    const localName = (specifier.propertyName ?? specifier.name).text;
    if (statement.moduleSpecifier) return resolveIn(statement.moduleSpecifier, localName);
    const symbol = checker.getExportSpecifierLocalTargetSymbol(specifier);
    const imported = symbol?.declarations?.find(
      (declaration) => ts.isImportSpecifier(declaration) || ts.isImportClause(declaration),
    );
    if (!imported) return symbol?.valueDeclaration ?? REFUSED;
    const importName = ts.isImportClause(imported) ? "default" : (imported.propertyName ?? imported.name).text;
    const declaration = ts.isImportClause(imported) ? imported.parent : imported.parent.parent.parent;
    return resolveIn(declaration.moduleSpecifier, importName);
  }
  const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined;
  if (!modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) return null;
  if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) {
    const isDefault = modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword);
    return (isDefault ? "default" : statement.name?.text) === name ? statement : null;
  }
  if (!ts.isVariableStatement(statement)) return null;
  for (const declaration of statement.declarationList.declarations) {
    const identifier = bindingIdentifier(declaration.name, name);
    if (identifier) return checker.getSymbolAtLocation(identifier)?.valueDeclaration ?? REFUSED;
  }
  return null;
}

function bindingIdentifier(name: ts.BindingName, text: string): ts.Identifier | undefined {
  if (ts.isIdentifier(name)) return name.text === text ? name : undefined;
  for (const element of name.elements) {
    const found = ts.isOmittedExpression(element) ? undefined : bindingIdentifier(element.name, text);
    if (found) return found;
  }
  return undefined;
}
