// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9988) The files of a program of texts in memory, as TypeScript's `createProgram` finds them: the library first, then
 * each file behind those that it imports or references. It does not follow `/// <reference types="…" />`.
 */
import { isJavaScriptSyntax } from "../shared/js-source-file.js";
import { ts } from "../ts-api.js";

type SourceOptions = ts.CreateSourceFileOptions & { readonly packageJsonScope?: unknown };
type SetModuleIndicator = NonNullable<ts.CreateSourceFileOptions["setExternalModuleIndicator"]>;

/** Functions of TypeScript that it does not declare. */
const internal = ts as unknown as {
  /** Library names, such as `es2015.core`, in the order in which TypeScript lists their files. */
  readonly libMap: ReadonlyMap<string, string>;
  forEachDynamicImportOrRequireCall(
    file: ts.SourceFile,
    includeTypes: boolean,
    onlyLiterals: boolean,
    visit: (node: ts.Node, specifier: ts.StringLiteralLike) => void,
  ): void;
  getImpliedNodeFormatForFileWorker(
    fileName: string,
    cache: undefined,
    host: ts.CompilerHost,
    options: ts.CompilerOptions,
  ): SourceOptions["impliedNodeFormat"] | SourceOptions;
  getJSXImplicitImportBase(options: ts.CompilerOptions, file: ts.SourceFile): string | undefined;
  getJSXRuntimeImport(base: string | undefined, options: ts.CompilerOptions): string | undefined;
  getSetExternalModuleIndicator(options: ts.CompilerOptions): SetModuleIndicator;
  resolveTripleslashReference(path: string, containingFile: string): string;
};
const { libMap } = internal;

/** `NodeFlags.PossiblyContainsDynamicImport`, which the parser sets. */
const MAY_IMPORT_LATER = (ts.NodeFlags as unknown as Record<string, number>).PossiblyContainsDynamicImport!;

const specifierOf = (statement: ts.Statement): ts.Expression | undefined => {
  if (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) return statement.moduleSpecifier;
  if (!ts.isImportEqualsDeclaration(statement)) return undefined;
  const { moduleReference } = statement;
  return ts.isExternalModuleReference(moduleReference) ? moduleReference.expression : undefined;
};

/** The module of the functions that JSX in `file` calls, which TypeScript imports into each file that could hold it. */
function jsxRuntime(file: ts.SourceFile, options: ts.CompilerOptions): ts.StringLiteral | undefined {
  if (!isJavaScriptSyntax(file) && (file.isDeclarationFile || !ts.isExternalModule(file))) return undefined;
  const name = internal.getJSXRuntimeImport(internal.getJSXImplicitImportBase(options, file), options);
  return name ? Object.assign(ts.factory.createStringLiteral(name), { parent: file }) : undefined;
}

/** The modules that `file` names, the imports and re-exports of its top level before those inside it. */
function importedModules(file: ts.SourceFile, options: ts.CompilerOptions): readonly ts.StringLiteralLike[] {
  const runtime = jsxRuntime(file, options);
  const specifiers: ts.StringLiteralLike[] = runtime ? [runtime] : [];
  const collect = (statements: readonly ts.Statement[], isAmbient: boolean): void => {
    for (const statement of statements) {
      const specifier = specifierOf(statement);
      if (specifier && ts.isStringLiteral(specifier) && specifier.text)
        if (!isAmbient || !ts.isExternalModuleNameRelative(specifier.text)) specifiers.push(specifier);
      if (!isAmbient && ts.isModuleDeclaration(statement) && declaresModule(statement, file))
        collect((statement.body as ts.ModuleBlock).statements, true);
    }
  };
  collect(file.statements, false);
  if (isJavaScriptSyntax(file) || file.flags & MAY_IMPORT_LATER)
    internal.forEachDynamicImportOrRequireCall(file, true, true, (_node, specifier) => specifiers.push(specifier));
  return specifiers;
}

/** `declare module "m" { … }` in a script. In a module it adds to a module that something else imports. */
const declaresModule = (node: ts.ModuleDeclaration, file: ts.SourceFile): boolean =>
  ts.isStringLiteral(node.name) &&
  !!node.body &&
  !ts.isExternalModule(file) &&
  (file.isDeclarationFile || !!node.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.DeclareKeyword));

/** What a program holds without `allowJs`. It has JSON files with a module resolution such as `Bundler`. */
const SOURCE = /.\.(?:tsx?|[cm]ts|json)$/;
const REFERENCED_WITHOUT_EXTENSION = [".ts", ".tsx", ".d.ts", ".js", ".jsx"];
const JAVASCRIPT = /.\.(?:jsx?|[cm]js)$/;

export interface ProgramFiles {
  readonly files: readonly ts.SourceFile[];
  /** The name of the file that each specifier leads to. */
  readonly modules: ReadonlyMap<ts.Node, string>;
}

export function programFiles(
  roots: readonly string[],
  options: ts.CompilerOptions,
  host: ts.CompilerHost,
): ProgramFiles {
  const found = new Map<string, ts.SourceFile | undefined>();
  const targets = new Map<ts.Node, string>();
  const library: ts.SourceFile[] = [];
  const own: ts.SourceFile[] = [];
  const setExternalModuleIndicator = internal.getSetExternalModuleIndicator(options);

  const parse = (name: string): ts.SourceFile | undefined => {
    const format = internal.getImpliedNodeFormatForFileWorker(name, undefined, host, options);
    return host.getSourceFile(name, {
      ...(typeof format === "object" ? format : { impliedNodeFormat: format }),
      languageVersion: options.target!,
      setExternalModuleIndicator,
      jsDocParsingMode: host.jsDocParsingMode,
    });
  };
  /** Adds a file behind those that it names, and answers whether there is one. */
  const add = (name: string, files: ts.SourceFile[]): boolean => {
    if (found.has(name) || !(SOURCE.test(name) || (options.allowJs && JAVASCRIPT.test(name)))) return !!found.get(name);
    const file = parse(name);
    found.set(name, file);
    if (!file) return false;
    // TypeScript sorts errors by it.
    Object.assign(file, { path: name });
    for (const { fileName } of file.referencedFiles) {
      const referenced = internal.resolveTripleslashReference(fileName, name);
      if (/\.[^/]*$/.test(referenced)) add(referenced, files);
      else REFERENCED_WITHOUT_EXTENSION.some((extension) => add(referenced + extension, files));
    }
    for (const { fileName } of file.libReferenceDirectives) {
      const libraryFile = libMap.get(fileName.toLowerCase());
      if (libraryFile) add(libraryFile, library);
    }
    const modules = importedModules(file, options);
    const resolved = host.resolveModuleNameLiterals!(modules, name, undefined, options, file, undefined);
    resolved.forEach(({ resolvedModule }, index) => {
      if (!resolvedModule) return;
      targets.set(modules[index]!, resolvedModule.resolvedFileName);
      add(resolvedModule.resolvedFileName, own);
    });
    files.push(file);
    return true;
  };
  for (const root of roots) add(root, own);
  if (!own.some(({ hasNoDefaultLib }) => hasNoDefaultLib)) add(host.getDefaultLibFileName(options), library);
  return { files: [...library.sort((a, b) => libraryRank(a) - libraryRank(b)), ...own], modules: targets };
}

const LIBRARY_FILES = ["lib.d.ts", ...new Set(libMap.values())];
function libraryRank({ fileName }: ts.SourceFile): number {
  const rank = LIBRARY_FILES.indexOf(fileName);
  return rank < 0 ? LIBRARY_FILES.length : rank;
}
