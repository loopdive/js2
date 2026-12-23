// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8844) The modules an `import()` of a program may load (§13.3.10). The graph is closed when the program is compiled:
 * a specifier that names none of its modules rejects at run time.
 *
 * A literal specifier resolves as a static import's does. Any other is compared at run time with the relative names of
 * the program's modules, as the importing module spells them. A module that only `import()` reaches is deferred: its
 * module-init runs when the first import of it is performed (`module-evaluation.ts`), and never at startup.
 */
import {
  buildBareSpecifierLookup,
  normalizeMultiFileName,
  resolveMultiFileModule,
  stripMultiFileExtension,
} from "../../checker/multi-file-paths.js";
import { forEachChild, ts } from "../../ts-api.js";
import { programModuleOf } from "./module-export-resolution.js";

/** A specifier an `import()` may name, and what it loads: a file with the Script goal can be loaded by none. */
export interface DynamicImportTarget {
  readonly specifier: string;
  readonly module: ts.SourceFile;
  /** Why loading the module rejects with a SyntaxError: it is no source of the program. */
  readonly error?: string;
}

/** The modules an `import()` names that do not link, and what is wrong with each (`compiler/linked-program.ts`). */
export type UnlinkedModules = ReadonlyMap<ts.SourceFile, string>;

const isLoadable = ({ module, error }: DynamicImportTarget): boolean =>
  error === undefined && ts.isExternalModule(module);

export interface DynamicImports {
  /** What each `import()` of the program may load: a literal specifier's one module, or none. */
  readonly targets: ReadonlyMap<ts.CallExpression, readonly DynamicImportTarget[]>;
  /** The modules some `import()` may load: each one's namespace is read as an object. */
  readonly loaded: ReadonlySet<ts.SourceFile>;
  /** The modules startup does not evaluate: only an `import()` reaches them, or nothing does. */
  readonly deferred: ReadonlySet<ts.SourceFile>;
  /** The modules with one guarded evaluation (`module-evaluation.ts`): `loaded`, all that those import, and `deferred`. */
  readonly evaluated: ReadonlySet<ts.SourceFile>;
  /** The other modules `module` imports, in the order it requests them (§16.2.1.6.1.3 step 11). */
  readonly requested: (module: ts.SourceFile) => readonly ts.SourceFile[];
}

export const NO_DYNAMIC_IMPORTS: DynamicImports = Object.freeze({
  targets: new Map(),
  loaded: new Set<ts.SourceFile>(),
  deferred: new Set<ts.SourceFile>(),
  evaluated: new Set<ts.SourceFile>(),
  requested: () => [],
});

export function isImportCall(node: ts.Node): node is ts.CallExpression {
  return ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword;
}

/** Each `import()` of `source`. */
function importCalls(source: ts.SourceFile): readonly ts.CallExpression[] {
  if (!source.text.includes("import")) return [];
  const calls: ts.CallExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (isImportCall(node)) calls.push(node);
    forEachChild(node, visit);
  };
  visit(source);
  return calls;
}

/** The names `importer` can give `module`: its path relative to the importer, with and without its extension. */
function relativeSpecifiers(importer: ts.SourceFile, module: ts.SourceFile): readonly string[] {
  const from = normalizeMultiFileName(importer.fileName).split("/").slice(0, -1);
  const to = normalizeMultiFileName(module.fileName).split("/");
  let shared = 0;
  while (shared < from.length && shared < to.length - 1 && from[shared] === to[shared]) shared++;
  const up = from.length - shared;
  const path = (up === 0 ? "./" : "../".repeat(up)) + to.slice(shared).join("/");
  return [path, stripMultiFileExtension(path)];
}

/** The program as its preparation is given it. */
interface DynamicImportProgram {
  readonly checker: ts.TypeChecker;
  readonly sourceFiles: readonly ts.SourceFile[];
  readonly entrySource: ts.SourceFile;
  readonly inventoryOptions?: {
    readonly resolvedDependencies?: ReadonlyMap<ts.SourceFile, readonly ts.SourceFile[]>;
  };
  readonly unlinkedModules?: UnlinkedModules;
}

export function programDynamicImports({
  checker,
  sourceFiles,
  entrySource,
  inventoryOptions,
  unlinkedModules = new Map(),
}: DynamicImportProgram): DynamicImports {
  const calls = sourceFiles.flatMap(importCalls);
  if (calls.length === 0) return NO_DYNAMIC_IMPORTS;
  const modules = [...sourceFiles, ...unlinkedModules.keys()];
  const checked = programModuleOf(checker, modules);
  const byName = new Map(modules.map((source) => [normalizeMultiFileName(source.fileName), source]));
  const bareNames = buildBareSpecifierLookup(byName);
  /** The module of a specifier: the checker's, or for one without an import or export, which it knows as no module, by name. */
  const moduleOf = (specifier: ts.StringLiteralLike): ts.SourceFile | undefined => {
    const named = resolveMultiFileModule(specifier.text, specifier.getSourceFile().fileName, byName, bareNames);
    return checked(specifier) ?? (named && byName.get(named.resolvedFileName));
  };
  const targetsOf = (call: ts.CallExpression): readonly DynamicImportTarget[] => {
    const specifier = call.arguments[0];
    if (specifier && ts.isStringLiteralLike(specifier)) {
      const module = moduleOf(specifier);
      return module ? [{ specifier: specifier.text, module, error: unlinkedModules.get(module) }] : [];
    }
    const names = new Map<string, ts.SourceFile>();
    for (const module of modules)
      for (const name of relativeSpecifiers(call.getSourceFile(), module))
        if (!names.has(name)) names.set(name, module);
    return [...names].map(([specifier, module]) => ({ specifier, module, error: unlinkedModules.get(module) }));
  };
  const targets = new Map(calls.map((call) => [call, targetsOf(call)]));
  const importsOf = (module: ts.SourceFile): ReadonlySet<ts.SourceFile> => {
    const requested = module.statements.flatMap((statement) =>
      (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&
      !isTypeOnly(statement) &&
      statement.moduleSpecifier &&
      ts.isStringLiteral(statement.moduleSpecifier)
        ? [moduleOf(statement.moduleSpecifier)]
        : [],
    );
    return new Set(
      [...requested, ...(inventoryOptions?.resolvedDependencies?.get(module) ?? [])].filter(
        (other) => other !== undefined,
      ),
    );
  };
  const reached = (from: Iterable<ts.SourceFile>): ReadonlySet<ts.SourceFile> => {
    const modules = new Set(from);
    for (const module of modules) for (const imported of importsOf(module)) modules.add(imported);
    return modules;
  };
  const loaded = new Set(
    [...targets.values()]
      .flat()
      .filter(isLoadable)
      .map((row) => row.module),
  );
  const eager = reached([entrySource]);
  const deferred = new Set(sourceFiles.filter((module) => ts.isExternalModule(module) && !eager.has(module)));
  return {
    targets,
    loaded,
    evaluated: reached([...loaded, ...deferred]),
    deferred,
    requested: (module) => [...importsOf(module)].filter((other) => other !== module),
  };
}

/**
 * The sources whose bindings' value homes are decided together: the modules, an entry with the Module goal among them; a
 * Script entry is on its own, since its scope is the realm's.
 */
export const valueHomeGroups = (
  startupSources: readonly ts.SourceFile[],
  { deferred }: DynamicImports,
): readonly (readonly ts.SourceFile[])[] =>
  startupSources.every(ts.isExternalModule) ? [[...startupSources, ...deferred]] : [startupSources, [...deferred]];

const isTypeOnly = (statement: ts.ImportDeclaration | ts.ExportDeclaration): boolean =>
  (ts.isImportDeclaration(statement) ? statement.importClause : statement)?.isTypeOnly === true;
