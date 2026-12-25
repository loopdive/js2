// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9177) What a program needs that the IR path lacks, above all things of its host: a module of this path imports only clocks,
 * a wake-up call and the page.
 * Read from the checked program before anything is compiled: the errors name what the program asks for and where.
 */
import { isDomDeclaration, type MultiTypedAST } from "../checker/index.js";
import {
  GLOBAL_VALUE_NAMES,
  HOST_ONLY_GLOBAL_NAMES,
  STANDALONE_ABSENT_GLOBAL_NAMES,
} from "../shared/contracts/provided-global-name.js";
import { ts } from "../ts-api.js";
import { skipOuterExpressions } from "../shared/binding-writes.js";
import { GLOBAL_LIBRARIES } from "../compiler/global-libraries.js";
import { isTypeScriptName } from "./javascript-program.js";
import { isBareProcess, type SystemUse } from "./system-program.js";
import { isWebgpuName, type WebgpuUse } from "./webgpu-program.js";

/** What a program asks for, in words, and the first place that does. */
export interface ProgramNeed {
  readonly what: string;
  readonly at: ts.Node;
}

const isDeclaredOnly = (node: ts.Node): boolean =>
  ts.canHaveModifiers(node) &&
  ts.getModifiers(node)?.some(({ kind }) => kind === ts.SyntaxKind.DeclareKeyword) === true;

/** The names of variables, functions and classes that the statements declare. */
function declaredNames(statements: readonly ts.Statement[]): string[] {
  return statements
    .flatMap((statement): readonly ts.Node[] =>
      ts.isVariableStatement(statement) ? statement.declarationList.declarations : [statement],
    )
    .map((declaration) => (declaration as Partial<ts.NamedDeclaration>).name)
    .flatMap((name) => (name && ts.isIdentifier(name) ? [name.text] : []));
}

/** The names the program declares without a value: a `declare function` and its like, also inside `declare global`. */
function ambientNames(files: readonly ts.SourceFile[]): Set<string> {
  const declared = files.flatMap((file) => file.statements.filter(isDeclaredOnly));
  const inGlobal = declared.flatMap((statement) =>
    ts.isModuleDeclaration(statement) && statement.body && ts.isModuleBlock(statement.body)
      ? [...statement.body.statements]
      : [],
  );
  // A `const enum` has its values in the declaration.
  const values = [...declared, ...inGlobal].filter(
    (statement) => !ts.isInterfaceDeclaration(statement) && !ts.isEnumDeclaration(statement),
  );
  return new Set(declaredNames(values));
}

/** The names Node, Deno and Bun define beyond the ones the checker's library or {@link HOST_ONLY_GLOBAL_NAMES} has. */
const RUNTIME_NAMES: ReadonlySet<string> = new Set(["Buffer", "__dirname", "__filename", "Deno", "Bun"]);

const HOST_NAMES = [HOST_ONLY_GLOBAL_NAMES, STANDALONE_ABSENT_GLOBAL_NAMES, RUNTIME_NAMES];

/** The globals of the page or of Node that js2 has itself: timers, `TextDecoder` and the like. */
const OWN_NAMES: ReadonlySet<string> = new Set(GLOBAL_LIBRARIES.flatMap(({ library }) => library.globals));

/** Whether the realm lacks the global `name`, which the page's or Node's has. */
function isHostGlobal(name: string, checker: ts.TypeChecker): boolean {
  if (OWN_NAMES.has(name)) return false;
  if (HOST_NAMES.some((names) => names.has(name))) return true;
  if (GLOBAL_VALUE_NAMES.has(name)) return false;
  const global = checker.resolveName(name, undefined, ts.SymbolFlags.Value, false);
  return global?.declarations?.some(isDomDeclaration) === true;
}

/** What the identifier reads, or nothing where it only names a type, a member or a declaration. */
function valueSymbol(name: ts.Identifier, checker: ts.TypeChecker): ts.Symbol | "none" | undefined {
  const { parent } = name;
  if (ts.isShorthandPropertyAssignment(parent)) return checker.getShorthandAssignmentValueSymbol(parent);
  if (ts.isPropertyAccessExpression(parent) && parent.name === name) {
    const object = skipOuterExpressions(parent.expression);
    return ts.isIdentifier(object) && object.text === "globalThis" ? undefined : "none";
  }
  if ((parent as Partial<ts.NamedDeclaration>).name === name || ts.isPartOfTypeNode(name)) return "none";
  if (ts.isLabeledStatement(parent) || ts.isBreakOrContinueStatement(parent)) return "none";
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

/** Whether an `if` in front of the statement asks for `name` and leaves. */
function followsGuard(statement: ts.Node, name: string): boolean {
  const { parent } = statement;
  if (!ts.isBlock(parent) && !ts.isSourceFile(parent)) return false;
  const leaves = (branch: ts.Statement): boolean => {
    const last = ts.isBlock(branch) ? branch.statements.at(-1) : branch;
    return last !== undefined && (ts.isReturnStatement(last) || ts.isThrowStatement(last));
  };
  return parent.statements
    .slice(0, parent.statements.indexOf(statement as ts.Statement))
    .some((before) => ts.isIfStatement(before) && leaves(before.thenStatement) && asksFor(before.expression, name));
}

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
    if (followsGuard(node, name.text)) return true;
  }
  return false;
}

/** Whether `file` reads the imported `name` as a value: in TypeScript an import that only names types leaves no trace. */
function readsValue(file: ts.SourceFile, name: string, checker: ts.TypeChecker): boolean {
  const reads = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && node.text === name && valueSymbol(node, checker) !== "none") ||
    (!ts.isImportDeclaration(node) && ts.forEachChild(node, reads) === true);
  return reads(file);
}

/** Whether the import or re-export loads its module, and does not just name types of it. */
function loadsModule(
  statement: ts.ImportDeclaration | ts.ExportDeclaration,
  file: ts.SourceFile,
  checker: ts.TypeChecker,
): boolean {
  const clause = ts.isImportDeclaration(statement) ? statement.importClause : statement;
  if (clause === undefined) return true;
  if (clause.isTypeOnly) return false;
  const bindings = ts.isImportClause(clause) ? clause.namedBindings : clause.exportClause;
  const elements = bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings)) ? bindings.elements : [];
  const values = [...elements].filter(({ isTypeOnly }) => !isTypeOnly);
  if (ts.isExportDeclaration(clause) || !isTypeScriptName(file.fileName))
    return elements.length === 0 || values.length > 0;
  const names = [clause.name, bindings && ts.isNamespaceImport(bindings) ? bindings.name : undefined];
  return [...names, ...values.map(({ name }) => name)].some((name) => name && readsValue(file, name.text, checker));
}

/** The need for the module `specifier` names, unless it is part of the program. */
function missingModule(specifier: ts.Expression, checker: ts.TypeChecker): ProgramNeed[] {
  // A module that is only declared, as the checker declares Node's, has no code here.
  const module = checker.getSymbolAtLocation(specifier);
  const inProgram = module?.declarations?.some((declaration) => ts.isSourceFile(declaration));
  return inProgram ? [] : [{ what: `the module ${specifier.getText()}`, at: specifier }];
}

/** The modules that imports and re-exports load and neither the program nor the library of `system` has. */
function missingModules(file: ts.SourceFile, checker: ts.TypeChecker, system: SystemUse | undefined): ProgramNeed[] {
  const served = system?.imports.get(file.fileName);
  const isServed = (statement: ts.Statement): boolean =>
    ts.isImportDeclaration(statement) && served?.has((statement.moduleSpecifier as ts.StringLiteral).text) === true;
  return file.statements.flatMap((statement) =>
    (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&
    statement.moduleSpecifier &&
    !isServed(statement) &&
    loadsModule(statement, file, checker)
      ? missingModule(statement.moduleSpecifier, checker)
      : [],
  );
}

/** (#9042) The generators a module declares at its top: calling one throws until a module graph gives them a prototype. */
const moduleGenerators = (file: ts.SourceFile): ProgramNeed[] =>
  (ts.isExternalModule(file) ? file.statements.filter(ts.isFunctionDeclaration) : [])
    .filter(({ asteriskToken }) => asteriskToken !== undefined)
    .map((at) => ({ what: `the generator '${at.name?.text ?? "default"}' of a module`, at }));

/** The libraries that a command has, each where the program uses it. */
export interface CommandLibraries {
  readonly system?: SystemUse;
  readonly webgpu?: WebgpuUse;
}

/** The needs, each once, but for those that a library of a command serves. */
export function programNeeds(
  { sourceFiles, checker }: MultiTypedAST,
  { system, webgpu }: CommandLibraries = {},
): ProgramNeed[] {
  const own = new Set(sourceFiles);
  const ambient = ambientNames(sourceFiles);
  // A script's own `const name` stands beside the page's `name`, for which the checker takes it.
  const ofScripts = new Set(
    sourceFiles
      .filter((file) => !ts.isExternalModule(file))
      .flatMap((file) => declaredNames(file.statements.filter((statement) => !isDeclaredOnly(statement)))),
  );
  const comesFromProgram = (symbol: ts.Symbol | undefined): boolean =>
    symbol?.declarations?.some(
      (declaration) =>
        own.has(declaration.getSourceFile()) &&
        !ts.isInterfaceDeclaration(declaration) &&
        !ts.findAncestor(declaration, isDeclaredOnly),
    ) === true;
  const candidates = new Map<string, boolean>();
  const isCandidate = (name: string): boolean => {
    let known = candidates.get(name);
    if (known === undefined)
      candidates.set(name, (known = !ofScripts.has(name) && (ambient.has(name) || isHostGlobal(name, checker))));
    return known;
  };
  const needs = new Map<string, ProgramNeed>();
  const add = (need: ProgramNeed): void => {
    if (!needs.has(need.what)) needs.set(need.what, need);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && isCandidate(node.text)) {
      const symbol = valueSymbol(node, checker);
      const isServed = (system && isBareProcess(node)) || (webgpu && isWebgpuName(node));
      if (symbol !== "none" && !isServed && !comesFromProgram(symbol) && !isGuarded(node))
        add({ what: `'${node.text}'`, at: node });
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
      if (node.arguments[0] && ts.isStringLiteralLike(node.arguments[0]))
        missingModule(node.arguments[0], checker).forEach(add);
    ts.forEachChild(node, visit);
  };
  for (const library of [system, webgpu]) library?.missing.forEach(add);
  for (const file of sourceFiles) {
    if (file.isDeclarationFile) continue;
    [...missingModules(file, checker, system), ...moduleGenerators(file)].forEach(add);
    visit(file);
  }
  return [...needs.values()];
}
