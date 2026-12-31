// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9165) The modules of a program, where the analysis can take them together: startup runs them one after the other,
// and an imported name means a declaration in another of them.
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import { isImportCall, namedModules } from "../../modules/dynamic-imports.js";
import { type ImportCall, importPhase } from "../../../shared/import-calls.js";
import { type ImportBinding, isResolvedBinding, type ModuleExports } from "../../modules/module-export-resolution.js";
import { aliasedSymbol } from "../../../shared/aliased-symbol.js";
import { moduleRequests, namesValue } from "../../../shared/module-requests.js";

export interface ProgramModules {
  /** In the order in which they run. */
  readonly sources: ReadonlySet<ts.SourceFile>;
  /** Whether other code gets what the entry exports only once all have run. */
  readonly isEntryLast: boolean;
  /** What the import names; nothing where it is undefined, or a value without a declaration that has a name. */
  bindingOf(binding: ImportBinding): ts.Declaration | undefined;
  /** Whether code gets the value of the declaration otherwise than by an import that names it. */
  isHandedOut(declaration: ts.Declaration): boolean;
  /** Nothing is known of the order in which they run, nor of when one runs in the middle of another. */
  readonly isUnordered?: boolean;
  /** Those that hold the code of a CommonJS file, which is sloppy unless it says otherwise. */
  readonly sloppy?: ReadonlySet<ts.SourceFile>;
  /** Whether that is so of a variable of the module. */
  handsOutVariable(source: ts.SourceFile): boolean;
  /** (#10036) Whether the `import()` names a module that the program does not hold, so that its promise is rejected. */
  loadsNothing(call: ImportCall): boolean;
}

/** Whether statements of the file import others. */
const importsFiles = ({ statements }: ts.SourceFile): boolean =>
  statements.some(
    (each) => api.isImportDeclaration(each) || (api.isExportDeclaration(each) && each.moduleSpecifier !== undefined),
  );

/** `source` counts as the whole program. One that imports others may be in a cycle with them. */
export const onlyModule = (
  source: ts.SourceFile,
  loadsNothing: ProgramModules["loadsNothing"] = () => false,
): ProgramModules => ({
  sources: new Set([source]),
  isEntryLast: !importsFiles(source),
  bindingOf: () => undefined,
  isHandedOut: () => false,
  handsOutVariable: () => false,
  loadsNothing,
});

export interface ProgramOrder {
  /** In the order in which they run; a module that others import never waits (`prepared-import-refusals.ts`). */
  readonly sources: readonly ts.SourceFile[];
  readonly entry: ts.SourceFile;
  readonly isScript: boolean;
}

/** What imports mean, and which exports code gets that no import names. */
function moduleLinks(checker: ts.TypeChecker, exports: ModuleExports) {
  const handedOut = new Set<ts.Declaration>();
  const bindingOf = (binding: ImportBinding): ts.Declaration | undefined => {
    const resolution = exports.importBinding(binding);
    return resolution !== undefined && isResolvedBinding(resolution) ? resolution : undefined;
  };
  /** (#9910) An `enum` is no reason to give up: what its members hold counts as unknown, unless the caller proves it. */
  const isEnum = (symbol: ts.Symbol | undefined): boolean =>
    symbol !== undefined && ((aliasedSymbol(checker, symbol)?.flags ?? 0) & api.SymbolFlags.Enum) !== 0;
  const handOutOne = (module: ts.SourceFile, exported: string): boolean => {
    const declaration = exports.resolve(module, exported);
    if (!isResolvedBinding(declaration)) {
      const symbols = checker.getExportsOfModule(checker.getSymbolAtLocation(module)!);
      return isEnum(symbols.find(({ name }) => name === exported));
    }
    const name = api.getNameOfDeclaration(declaration);
    // The one with the body of a function that has overloads is among those of the symbol.
    const others = name && checker.getSymbolAtLocation(name)?.declarations;
    for (const each of [declaration, ...(others ?? [])]) handedOut.add(each);
    return true;
  };
  /** Marks all exports of the module as handed out; false where one of them is not known. */
  const handOut = (module: ts.SourceFile): boolean =>
    exports
      .exportedNames(module)
      .map((exported) => handOutOne(module, exported))
      .every(Boolean);
  const links = {
    bindingOf,
    isHandedOut: (declaration: ts.Declaration) => handedOut.has(declaration),
    handsOutVariable: (source: ts.SourceFile) =>
      [...handedOut].some((each) => each.getSourceFile() === source && isVariable(each)),
  };
  return { links, handOut, isEnum };
}

/**
 * (#9859) The files of a package for an audit, in no order. An import that means nothing here is for the audit what the
 * host gives, so nothing is refused.
 */
export function auditedModules(
  sources: readonly ts.SourceFile[],
  checker: ts.TypeChecker,
  exports: ModuleExports,
  sloppy: ReadonlySet<ts.SourceFile>,
): ProgramModules {
  const { links, handOut } = moduleLinks(checker, exports);
  for (const statement of sources.flatMap(({ statements }) => [...statements])) {
    const isAll = api.isImportDeclaration(statement)
      ? statement.importClause?.namedBindings !== undefined &&
        api.isNamespaceImport(statement.importClause.namedBindings)
      : api.isExportDeclaration(statement) &&
        statement.exportClause !== undefined &&
        api.isNamespaceExport(statement.exportClause);
    const module = isAll ? exports.moduleOf((statement as ts.ImportDeclaration).moduleSpecifier) : undefined;
    if (module) handOut(module);
  }
  return {
    sources: new Set(sources),
    isEntryLast: false,
    isUnordered: true,
    sloppy,
    ...links,
    loadsNothing: () => false,
  };
}

/** The modules of the program; undefined where one asks for code that is not among them, or runs before what it imports. */
export function programModules(
  { sources, entry, isScript }: ProgramOrder,
  checker: ts.TypeChecker,
  exports: ModuleExports,
): ProgramModules | undefined {
  const loadsNothing = (call: ImportCall): boolean => {
    const [specifier] = call.arguments;
    return (
      importPhase(call) === "evaluation" &&
      specifier !== undefined &&
      api.isStringLiteralLike(specifier) &&
      // A library that comes with the compiler is none of the `sources`.
      exports.moduleOf(specifier) === undefined &&
      namedModules(checker, call.getSourceFile(), [call], sources, exports.moduleOf).size === 0
    );
  };
  const loadsModule = (node: ts.Node): boolean =>
    (isImportCall(node) && !loadsNothing(node)) || api.forEachChild(node, loadsModule) === true;
  if (sources.some(loadsModule)) return undefined;
  if (sources.length === 1 && !importsFiles(entry)) return onlyModule(entry, loadsNothing);
  const isInOrder = (source: ts.SourceFile): boolean =>
    api.isExternalModule(source) && !exports.mayRunBeforeItsImports(source);
  if (isScript || !sources.every(isInOrder)) return undefined;

  const own = new Set(sources);
  const requestsModule = moduleRequests(checker);
  const { links, handOut, isEnum } = moduleLinks(checker, exports);
  /** The modules whose namespace object code can get. */
  const spread = new Set<ts.SourceFile>();
  const isKnown = (binding: ImportBinding): boolean => {
    const symbol = checker.getSymbolAtLocation(binding.name!);
    return links.bindingOf(binding) !== undefined || isEnum(symbol) || !namesValue(checker, symbol);
  };
  /** Marks what the statement gets from another module without naming it; false where something it gets is not known. */
  const followRequest = (statement: ts.Statement): boolean => {
    if (api.isImportEqualsDeclaration(statement)) return false;
    const isImport = api.isImportDeclaration(statement);
    if (!isImport && !(api.isExportDeclaration(statement) && statement.moduleSpecifier)) return true;
    if (!requestsModule(statement)) return true;
    const module = exports.moduleOf(statement.moduleSpecifier);
    if (!module || !own.has(module)) return false;
    if (!isImport) return !(statement.exportClause && api.isNamespaceExport(statement.exportClause)) || handOut(module);
    const { importClause } = statement;
    const names = importClause?.namedBindings;
    if (importClause?.name && !isKnown(importClause)) return false;
    if (!names || !api.isNamespaceImport(names)) return !names || names.elements.every(isKnown);
    spread.add(module);
    return handOut(module);
  };
  if (!sources.every(({ statements }) => statements.every(followRequest)) || !handOut(entry)) return undefined;
  return {
    sources: own,
    // (#9902) A program can get the namespace of its own entry.
    isEntryLast: !spread.has(entry),
    ...links,
    loadsNothing,
  };
}

const isVariable = (declaration: ts.Declaration): boolean =>
  api.isVariableDeclaration(declaration) || api.isBindingElement(declaration);
