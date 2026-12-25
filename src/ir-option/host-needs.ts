// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9177) What a program asks of its host that a module of the IR path does not take: such a module imports nothing.
 * Read from the checked program before anything is compiled, so that a program with such a need goes to the direct path
 * by what it asks for and never because the IR path failed on it.
 */
import { isDomDeclaration, type MultiTypedAST } from "../checker/index.js";
import {
  GLOBAL_VALUE_NAMES,
  HOST_ONLY_GLOBAL_NAMES,
  STANDALONE_ABSENT_GLOBAL_NAMES,
} from "../shared/contracts/provided-global-name.js";
import { ts } from "../ts-api.js";

/** `Date.now()`, `new Date()` and `Date()`: the IR path has no clock and answers 0. */
function readsClock(name: ts.Identifier): boolean {
  if (name.text !== "Date") return false;
  const use = name.parent;
  if (ts.isPropertyAccessExpression(use)) return use.expression === name && use.name.text === "now";
  if (ts.isNewExpression(use)) return use.expression === name && !use.arguments?.length;
  return ts.isCallExpression(use) && use.expression === name;
}

/** The names the program declares without a value: a `declare function` and its like. */
function ambientNames(files: readonly ts.SourceFile[]): Set<string> {
  const names = new Set<string>();
  for (const statement of files.flatMap((file) => [...file.statements])) {
    const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined;
    if (!modifiers?.some(({ kind }) => kind === ts.SyntaxKind.DeclareKeyword)) continue;
    const declared = ts.isVariableStatement(statement) ? statement.declarationList.declarations : [statement];
    for (const { name } of declared as readonly ts.NamedDeclaration[])
      if (name && ts.isIdentifier(name)) names.add(name.text);
  }
  return names;
}

/** Whether the realm lacks the global `name`, which the page's or Node's has. */
function isHostGlobal(name: string, checker: ts.TypeChecker): boolean {
  if (HOST_ONLY_GLOBAL_NAMES.has(name) || STANDALONE_ABSENT_GLOBAL_NAMES.has(name)) return true;
  if (GLOBAL_VALUE_NAMES.has(name)) return false;
  const global = checker.resolveName(name, undefined, ts.SymbolFlags.Value, false);
  return global?.declarations?.every(isDomDeclaration) === true;
}

/** What the identifier reads, or nothing where it only names a type, a member or a declaration. */
function valueSymbol(name: ts.Identifier, checker: ts.TypeChecker): ts.Symbol | "none" | undefined {
  const { parent } = name;
  if (ts.isShorthandPropertyAssignment(parent)) return checker.getShorthandAssignmentValueSymbol(parent);
  const isMember = ts.isPropertyAccessExpression(parent) && parent.name === name;
  const isDeclared = (parent as Partial<ts.NamedDeclaration>).name === name;
  return isMember || isDeclared || ts.isPartOfTypeNode(name) ? "none" : checker.getSymbolAtLocation(name);
}

/** Imports whose module is not part of the program, but for those of types alone. */
function missingModules(file: ts.SourceFile, checker: ts.TypeChecker): string[] {
  return file.statements.flatMap((statement) =>
    ts.isImportDeclaration(statement) &&
    statement.importClause &&
    !statement.importClause.isTypeOnly &&
    !checker.getSymbolAtLocation(statement.moduleSpecifier)
      ? [`the import of ${statement.moduleSpecifier.getText(file)}`]
      : [],
  );
}

/** The needs in words, each once. A global the program asks for by `typeof` is none: it runs without it. */
export function hostNeeds({ sourceFiles, checker }: MultiTypedAST): string[] {
  const own = new Set(sourceFiles);
  const ambient = ambientNames(sourceFiles);
  const candidates = new Map<string, boolean>();
  const isCandidate = (name: string): boolean => {
    let known = candidates.get(name);
    if (known === undefined) candidates.set(name, (known = ambient.has(name) || isHostGlobal(name, checker)));
    return known;
  };
  const comesFromProgram = (symbol: ts.Symbol | undefined): boolean =>
    symbol?.declarations?.some(
      (declaration) =>
        own.has(declaration.getSourceFile()) && !(ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Ambient),
    ) === true;
  const needs = new Set<string>();
  const used = new Set<string>();
  const tested = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      const clock = readsClock(node);
      const symbol = clock || isCandidate(node.text) ? valueSymbol(node, checker) : "none";
      if (symbol !== "none" && !comesFromProgram(symbol)) {
        if (clock) needs.add("the clock (Date)");
        else (ts.isTypeOfExpression(node.parent) ? tested : used).add(node.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  for (const file of sourceFiles) {
    if (file.isDeclarationFile) continue;
    for (const need of missingModules(file, checker)) needs.add(need);
    visit(file);
  }
  for (const name of used) if (!tested.has(name)) needs.add(`'${name}'`);
  return [...needs];
}
