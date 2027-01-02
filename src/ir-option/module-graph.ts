// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10129) What the modules of a program ask of each other, read from their syntax.

import {
  buildBareSpecifierLookup,
  buildProjectModuleResolutionLookup,
  normalizeMultiFileName,
  type ProjectModuleResolutions,
  multiFileResolver,
} from "../checker/multi-file-paths.js";
import { writtenLater } from "../ir/analysis/later-writes.js";
import { suspendsAtAwait } from "../ir/async/generator-selection.js";
import { isResolvedBinding } from "../ir/modules/export-resolution.js";
import { exportsOf, type ImportBinding } from "../ir/modules/resolve-export.js";
import { parseModule } from "../resolve/module-specifiers.js";
import { importExpressions, literalSpecifier } from "../shared/import-calls.js";
import { boundIdentifiers } from "../shared/var-declaration-lists.js";
import { ts } from "../ts-api.js";

export interface ProgramFiles {
  readonly files: Readonly<Record<string, string>>;
  readonly entry: string;
  readonly resolutions?: ProjectModuleResolutions;
}

/** Why the packages of a program cannot be linked. */
export class NotLinkable extends Error {}

export interface ProgramModule {
  /** Its name in the files of the program. */
  readonly file: string;
  readonly source: ts.SourceFile;
  /** In the order of the source, one for each statement that names a module. */
  readonly requests: readonly ModuleRequest[];
}

export interface ModuleRequest {
  readonly statement: ts.ImportDeclaration | ts.ExportDeclaration;
  readonly module: ProgramModule;
  /** The exports that the statement names, or `"all"` for `export *`. */
  readonly names: "all" | readonly string[];
  /** The binding of the whole module that the statement makes. */
  readonly namespace?: ts.NamespaceImport | ts.NamespaceExport;
}

export interface ModuleGraph {
  readonly entry: ProgramModule;
  /** What `export *` of `module` passes on. */
  starNames(module: ProgramModule): readonly string[];
  /** What the export is, one thing for all modules that pass it on. */
  bindingOf(module: ProgramModule, name: string): unknown;
  /** Whether the export has its last value once `module` has run. */
  isSettled(module: ProgramModule, name: string): boolean;
}

/** What the statement asks for by name: its import or export specifiers. */
function requestedNames(statement: ModuleRequest["statement"]): Pick<ModuleRequest, "names" | "namespace"> {
  const isImport = ts.isImportDeclaration(statement);
  const bindings = isImport ? statement.importClause?.namedBindings : statement.exportClause;
  const names = isImport && statement.importClause?.name ? ["default"] : [];
  if (!bindings) return { names: isImport ? names : "all" };
  if (ts.isNamespaceImport(bindings) || ts.isNamespaceExport(bindings)) return { names, namespace: bindings };
  for (const { name, propertyName = name } of bindings.elements) names.push(propertyName.text);
  return { names };
}

type FindModule = (specifier: ts.Expression) => ProgramModule | undefined;

function requestsOf({ file, source }: Omit<ProgramModule, "requests">, find: FindModule): ModuleRequest[] {
  return source.statements.flatMap((statement) => {
    if (!(ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) || !statement.moduleSpecifier)
      return [];
    const module = find(statement.moduleSpecifier);
    if (!module) throw new NotLinkable(`${file} imports ${statement.moduleSpecifier.getText()}, which is not found`);
    const phase = ts.isImportDeclaration(statement) && statement.importClause?.phaseModifier;
    if (phase || statement.attributes) throw new NotLinkable(`${file} has an import with a phase or an attribute`);
    return { statement, module, ...requestedNames(statement) };
  });
}

/** Refuses a module that waits, or that loads another one only when its code gets there. */
function assertRunsAtOnce({ file, source }: ProgramModule, find: FindModule): void {
  if (!/\b(?:await|import)\b/.test(source.text)) return;
  if (suspendsAtAwait(source)) throw new NotLinkable(`${file} awaits at its top level`);
  for (const call of importExpressions(source)) {
    const specifier = literalSpecifier(call);
    if (!specifier || find(specifier)) throw new NotLinkable(`${file} loads a module by import()`);
  }
}

/** The imports and the declarations of values in the scope of `module` itself, by name. */
function topLevelNames(module: ts.SourceFile): ReadonlyMap<string, ts.Declaration> {
  const found = new Map<string, ts.Declaration>();
  for (const statement of module.statements) {
    if (ts.isImportDeclaration(statement) && statement.importClause) {
      const { name, namedBindings } = statement.importClause;
      const imports: (ImportBinding | ts.NamespaceImport)[] = !namedBindings
        ? []
        : ts.isNamespaceImport(namedBindings)
          ? [namedBindings]
          : [...namedBindings.elements];
      if (name) found.set(name.text, statement.importClause);
      for (const binding of imports) found.set(binding.name!.text, binding);
    } else if (ts.isVariableStatement(statement)) {
      for (const { name } of statement.declarationList.declarations)
        for (const identifier of boundIdentifiers(name))
          found.set(identifier.text, identifier.parent as ts.VariableDeclaration | ts.BindingElement);
    } else if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name)
      found.set(statement.name.text, statement);
  }
  return found;
}

/** `answer` for each module once. */
function perModule<T>(answer: (module: ts.SourceFile) => T): (module: ts.SourceFile) => T {
  const known = new Map<ts.SourceFile, T>();
  return (module) => {
    if (!known.has(module)) known.set(module, answer(module));
    return known.get(module)!;
  };
}

/** A module whose requests are found after it. */
type ParsedModule = Omit<ProgramModule, "requests"> & { requests: readonly ModuleRequest[] };

/** How the files of a program, by their normalized names, find each other. */
export function programResolver({ files, resolutions }: Omit<ProgramFiles, "entry">) {
  const names = new Map(Object.keys(files).map((file) => [normalizeMultiFileName(file), file]));
  const resolved = buildProjectModuleResolutionLookup(resolutions);
  return { names, resolved, resolveImport: multiFileResolver(names, buildBareSpecifierLookup(names), resolved) };
}

/** The modules that the entry of a program reaches. */
export function moduleGraph(program: ProgramFiles): ModuleGraph {
  const { files, entry } = program;
  const { names, resolveImport } = programResolver(program);
  const modules = new Map<string, ParsedModule>();
  const waiting: ParsedModule[] = [];
  const moduleOf = (file: string): ProgramModule => {
    let module = modules.get(file);
    if (!module) {
      module = { file, source: parseModule(file, files[file]!), requests: [] };
      modules.set(file, module);
      waiting.push(module);
    }
    return module;
  };
  const find: FindModule = (specifier) => {
    if (!ts.isStringLiteralLike(specifier)) return undefined;
    const target = resolveImport(specifier, specifier.getSourceFile().fileName);
    return target && moduleOf(names.get(target.resolvedFileName)!);
  };
  const root = moduleOf(entry);
  for (let module = waiting.pop(); module; module = waiting.pop()) {
    module.requests = requestsOf(module, find);
    assertRunsAtOnce(module, find);
  }
  const scopeOf = perModule(topLevelNames);
  const isWrittenLater = perModule(writtenLater);
  const { resolve, exportedNames } = exportsOf({
    moduleOf: (specifier) => specifier && find(specifier)?.source,
    exported: ({ parent, name, propertyName = name }) => scopeOf(parent.getSourceFile()).get(propertyName.text),
    declared: ({ parent }) => parent as ts.VariableDeclaration | ts.BindingElement,
  });
  return {
    entry: root,
    starNames: ({ source }) => exportedNames(source).filter((name) => name !== "default"),
    bindingOf: ({ source }, exported) => resolve(source, exported),
    isSettled({ source }, exported) {
      const binding = resolve(source, exported);
      if (!isResolvedBinding(binding)) return false;
      const name = ts.getNameOfDeclaration(binding);
      return !name || !ts.isIdentifier(name) || !isWrittenLater(binding.getSourceFile())(name.text);
    },
  };
}
