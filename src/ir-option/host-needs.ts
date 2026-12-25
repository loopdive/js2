// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9177) What a program asks of its host that a module of the IR path does not take: such a module imports only
 * clocks, a wake-up call and the page.
 * Read from the checked program before anything is compiled, so that a program with such a need goes to the direct path
 * by what it asks for and never because the IR path failed on it.
 */
import { isDomDeclaration, type MultiTypedAST } from "../checker/index.js";
import { TIME_LIBRARIES } from "../compiler/timer-library.js";
import {
  GLOBAL_VALUE_NAMES,
  HOST_ONLY_GLOBAL_NAMES,
  STANDALONE_ABSENT_GLOBAL_NAMES,
} from "../shared/contracts/provided-global-name.js";
import { ts } from "../ts-api.js";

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

/** The globals of the page or of Node that js2 has itself: timers and the like. */
const OWN_NAMES: ReadonlySet<string> = new Set(TIME_LIBRARIES.flatMap(({ library }) => library.globals));

/** Whether the realm lacks the global `name`, which the page's or Node's has. */
function isHostGlobal(name: string, checker: ts.TypeChecker): boolean {
  if (OWN_NAMES.has(name)) return false;
  if (HOST_ONLY_GLOBAL_NAMES.has(name) || STANDALONE_ABSENT_GLOBAL_NAMES.has(name)) return true;
  if (GLOBAL_VALUE_NAMES.has(name)) return false;
  const global = checker.resolveName(name, undefined, ts.SymbolFlags.Value, false);
  return global?.declarations?.every(isDomDeclaration) === true;
}

/** What the identifier reads, or nothing where it only names a type, a member or a declaration. */
function valueSymbol(name: ts.Identifier, checker: ts.TypeChecker): ts.Symbol | "none" | undefined {
  const { parent } = name;
  if (ts.isShorthandPropertyAssignment(parent)) return checker.getShorthandAssignmentValueSymbol(parent);
  if (ts.isPropertyAccessExpression(parent) && parent.name === name) {
    const ofGlobalObject = ts.isIdentifier(parent.expression) && parent.expression.text === "globalThis";
    return ofGlobalObject ? undefined : "none";
  }
  if ((parent as Partial<ts.NamedDeclaration>).name === name || ts.isPartOfTypeNode(name)) return "none";
  const symbol = checker.getSymbolAtLocation(name);
  return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}

const SHORT_CIRCUITS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
]);

const asksFor = (node: ts.Node, name: string): boolean =>
  (ts.isTypeOfExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name) ||
  ts.forEachChild(node, (child) => asksFor(child, name)) === true;

/** Whether `name` is only asked for by `typeof`, or read where such a question decided: the program runs without it. */
function isGuarded(name: ts.Identifier): boolean {
  if (ts.isTypeOfExpression(name.parent)) return true;
  for (let node: ts.Node = name; node.parent; node = node.parent) {
    const { parent } = node;
    const question = ts.isIfStatement(parent)
      ? parent.expression
      : ts.isConditionalExpression(parent)
        ? parent.condition
        : ts.isBinaryExpression(parent) && SHORT_CIRCUITS.has(parent.operatorToken.kind)
          ? parent.left
          : node;
    if (question !== node && asksFor(question, name.text)) return true;
  }
  return false;
}

/** Imports and re-exports whose module is not part of the program, but for those of types alone. */
function missingModules(file: ts.SourceFile, checker: ts.TypeChecker): string[] {
  return file.statements.flatMap((statement) => {
    const names = ts.isImportDeclaration(statement) ? statement.importClause : statement;
    if (names === undefined || !(ts.isImportClause(names) || ts.isExportDeclaration(names)) || names.isTypeOnly)
      return [];
    const { moduleSpecifier } = statement as ts.ImportDeclaration | ts.ExportDeclaration;
    if (!moduleSpecifier) return [];
    // A module that is only declared, as the checker declares Node's, has no code here.
    const module = checker.getSymbolAtLocation(moduleSpecifier);
    const inProgram = module?.declarations?.some((declaration) => ts.isSourceFile(declaration));
    return inProgram ? [] : [`the module ${moduleSpecifier.getText(file)}`];
  });
}

/** The needs in words, each once. */
export function hostNeeds({ sourceFiles, checker }: MultiTypedAST): string[] {
  const own = new Set(sourceFiles);
  const ambient = ambientNames(sourceFiles);
  const comesFromProgram = (symbol: ts.Symbol | undefined): boolean =>
    symbol?.declarations?.some(
      (declaration) =>
        own.has(declaration.getSourceFile()) &&
        !(ts.getCombinedModifierFlags(declaration as ts.Declaration) & ts.ModifierFlags.Ambient),
    ) === true;
  const candidates = new Map<string, boolean>();
  const isCandidate = (name: string): boolean => {
    let known = candidates.get(name);
    if (known === undefined) candidates.set(name, (known = ambient.has(name) || isHostGlobal(name, checker)));
    return known;
  };
  const needs = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && isCandidate(node.text)) {
      const symbol = valueSymbol(node, checker);
      if (symbol !== "none" && !comesFromProgram(symbol) && !isGuarded(node)) needs.add(`'${node.text}'`);
    }
    ts.forEachChild(node, visit);
  };
  for (const file of sourceFiles) {
    if (file.isDeclarationFile) continue;
    for (const module of missingModules(file, checker)) needs.add(module);
    visit(file);
  }
  return [...needs];
}
