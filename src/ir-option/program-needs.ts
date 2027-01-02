// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9177) What a program needs that the IR path lacks, above all things of its host: a module of this path imports only clocks,
 * a wake-up call and the page.
 * Read from the checked program before anything is compiled: the errors name what the program asks for and where.
 */
import type { MultiTypedAST } from "../checker/index.js";
import { isDomDeclaration } from "../checker/library-text.js";
import {
  GLOBAL_VALUE_NAMES,
  HOST_ONLY_GLOBAL_NAMES,
  STANDALONE_ABSENT_GLOBAL_NAMES,
} from "../shared/contracts/provided-global-name.js";
import { bindingNames, packageOfFile } from "../resolve/module-specifiers.js";
import { writtenSpecifier } from "../shared/contracts/required-specifier.js";
import { unsupportedUse } from "../shared/contracts/unsupported-call.js";
import { isImportExpression } from "../shared/import-calls.js";
import { ts } from "../ts-api.js";
import { LIBRARY_GLOBALS } from "../compiler/global-libraries.js";
import { isTypeScriptName, ownSources } from "./javascript-program.js";
import { isGuarded, isInheritedGlobal, valueSymbol } from "./name-reads.js";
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

/** The names of variables, functions and classes that the statements declare, those in patterns too. */
function declaredNames(statements: readonly ts.Statement[]): ReadonlySet<string> {
  const names = new Set<string>();
  for (const statement of statements)
    if (ts.isVariableStatement(statement))
      for (const { name } of statement.declarationList.declarations) bindingNames(name, names);
    else {
      const { name } = statement as Partial<ts.NamedDeclaration>;
      if (name && ts.isIdentifier(name)) bindingNames(name, names);
    }
  return names;
}

/**
 * The names the program declares without a value: a `declare function` and its like, also inside `declare global`. A
 * built-in declared again, as `declare const Math: any`, is still the built-in.
 */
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
  return new Set(
    [...declaredNames(values)].filter((name) => !GLOBAL_VALUE_NAMES.has(name) && !LIBRARY_GLOBALS.has(name)),
  );
}

/** The names Node, Deno and Bun define beyond the ones the checker's library or {@link HOST_ONLY_GLOBAL_NAMES} has. */
const RUNTIME_NAMES: ReadonlySet<string> = new Set(["Buffer", "__dirname", "__filename", "Deno", "Bun"]);

const HOST_NAMES = [HOST_ONLY_GLOBAL_NAMES, STANDALONE_ABSENT_GLOBAL_NAMES, RUNTIME_NAMES];

/** Whether the realm lacks the global `name`, which the page's or Node's has. */
function isHostGlobal(name: string, checker: ts.TypeChecker): boolean {
  if (LIBRARY_GLOBALS.has(name) || isInheritedGlobal(name)) return false;
  if (HOST_NAMES.some((names) => names.has(name))) return true;
  if (GLOBAL_VALUE_NAMES.has(name)) return false;
  const global = checker.resolveName(name, undefined, ts.SymbolFlags.Value, false);
  return global?.declarations?.some(isDomDeclaration) === true;
}

/** (#10188) Whether `node` hands on the imported `name`, which is a value or of a module that is not there: `export { name }`. */
function handsOnValue(node: ts.Node, name: string, checker: ts.TypeChecker): boolean {
  if (
    !ts.isExportSpecifier(node) ||
    node.isTypeOnly ||
    node.parent.parent.moduleSpecifier ||
    (node.propertyName ?? node.name).text !== name
  )
    return false;
  const local = checker.getExportSpecifierLocalTargetSymbol(node);
  return local !== undefined && (checker.getAliasedSymbol(local).flags & ts.SymbolFlags.Value) !== 0;
}

/** Whether `file` reads the imported `name` as a value: in TypeScript an import that only names types leaves no trace. */
function readsValue(file: ts.SourceFile, name: string, checker: ts.TypeChecker): boolean {
  const reads = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && node.text === name && valueSymbol(node, checker) !== "none") ||
    handsOnValue(node, name, checker) ||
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
  if (inProgram) return [];
  const text = specifier.getText();
  const { name, part } = writtenSpecifier(text.slice(1, -1));
  return [{ what: unsupportedUse(name) ?? `the module ${part ? `"${name}"` : text}`, at: specifier }];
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

const NEEDS_OF_NODE: ReadonlySet<string> = new Set(["'process'", "'Buffer'", "'global'"]);

/** (#10057) Whether the need is a global that a program made for Node has. */
export const isMetInNode = ({ what }: { readonly what: string }): boolean => NEEDS_OF_NODE.has(what);

/** What the use of a page's global asks beyond its value, a call, `new` and `instanceof`. */
function lacksOfPage(name: ts.Identifier, symbol: ts.Symbol, checker: ts.TypeChecker): string | undefined {
  const { parent } = name;
  if (ts.isExpressionWithTypeArguments(parent)) return `a class that extends '${name.text}'`;
  const isOwnMember =
    ts.isPropertyAccessExpression(parent) &&
    parent.expression === name &&
    checker.getTypeOfSymbolAtLocation(symbol, name).getConstructSignatures().length > 0;
  return isOwnMember ? `'${name.text}.${parent.name.text}'` : undefined;
}

/** The libraries that a command has, each where the program uses it. */
export interface CommandLibraries {
  readonly system?: SystemUse;
  readonly webgpu?: WebgpuUse;
}

/**
 * The needs, each once for the program itself and for each package. `joined` names the globals that the program gets from its page, and from a library, and the
 * libraries what a command gets of `process`, `node:fs` and WebGPU.
 */
export function programNeeds(
  ast: MultiTypedAST,
  joined: { readonly page?: ReadonlySet<string>; readonly library?: readonly string[] },
  { system, webgpu }: CommandLibraries,
): ProgramNeed[] {
  const { sourceFiles, checker } = ast;
  const own = new Set(sourceFiles);
  const ambient = ambientNames(sourceFiles);
  // A script's own `const name` stands beside the page's `name`, for which the checker takes it.
  const defined = new Set([
    ...(joined.library ?? []),
    ...sourceFiles
      .filter((file) => !ts.isExternalModule(file))
      .flatMap((file) => [...declaredNames(file.statements.filter((statement) => !isDeclaredOnly(statement)))]),
  ]);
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
      candidates.set(
        name,
        (known =
          !defined.has(name) && (ambient.has(name) || joined.page?.has(name) === true || isHostGlobal(name, checker))),
      );
    return known;
  };
  const needs = new Map<string, ProgramNeed>();
  const add = (need: ProgramNeed): void => {
    // (#10180) What a package asks for is a warning only, so it does not stand for the same need of the program itself.
    const key = `${packageOfFile(need.at.getSourceFile().fileName)} ${need.what}`;
    if (!needs.has(key)) needs.set(key, need);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && isCandidate(node.text)) {
      const symbol = valueSymbol(node, checker);
      // A property of `globalThis` has no symbol: the page's globals are names only.
      const ofPage = symbol !== "none" && joined.page?.has(node.text) ? symbol : undefined;
      const what = ofPage ? lacksOfPage(node, ofPage, checker) : `'${node.text}'`;
      const isServed = (system && isBareProcess(node)) || (webgpu && isWebgpuName(node));
      if (what && symbol !== "none" && !isServed && !comesFromProgram(symbol) && !isGuarded(node, checker))
        add({ what, at: node });
    }
    if (isImportExpression(node) && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0]))
      missingModule(node.arguments[0], checker).forEach(add);
    ts.forEachChild(node, visit);
  };
  for (const library of [system, webgpu]) library?.missing.forEach(add);
  for (const file of ownSources(ast)) {
    missingModules(file, checker, system).forEach(add);
    visit(file);
  }
  return [...needs.values()];
}
