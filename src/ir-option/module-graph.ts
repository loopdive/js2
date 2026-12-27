// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10129) What the modules of a program ask of each other, read from their syntax: which files run in which order, and
// whether an export still changes after its module has run.

import {
  buildBareSpecifierLookup,
  buildProjectModuleResolutionLookup,
  normalizeMultiFileName,
  type ProjectModuleResolutions,
  resolveMultiFileModule,
} from "../checker/multi-file-paths.js";
import { bindingScope } from "../ir/analysis/ast-scope.js";
import { directExportNames, hasModifier, parseModule } from "../resolve/module-specifiers.js";
import { hasDynamicScope, identifierWritesOf } from "../shared/binding-writes.js";
import { opensVarScope } from "../shared/var-scopes.js";
import { ts } from "../ts-api.js";

export interface ProgramFiles {
  readonly files: Readonly<Record<string, string>>;
  readonly entry: string;
  readonly resolutions?: ProjectModuleResolutions;
}

/** An export of another module, or that whole module (`import * as`). */
interface Imported {
  readonly module: ProgramModule;
  readonly name: string | undefined;
}

/** The names a module asks of another one: `"all"` for its namespace, none where it only has to run. */
export interface ModuleRequest {
  readonly module: ProgramModule;
  readonly names: "all" | readonly string[];
}

/** A binding of `module`; `changes`: code of the module can assign it after the module has run. */
export interface ExportedBinding {
  readonly module: ProgramModule;
  readonly local: string;
  readonly changes: boolean;
}

/** Why the files of a program cannot be told apart by the order they run in. */
export class NoFixedOrder extends Error {}

const nameText = (name: ts.ModuleExportName | undefined): string | undefined => name?.text;

export class ProgramModule {
  /** In the order of the source, one for each statement that names a module. */
  readonly requests: ModuleRequest[] = [];
  readonly #imports = new Map<string, Imported>();
  readonly #exports = new Map<string, Imported | string>();
  readonly #stars: ProgramModule[] = [];
  #changing: ReadonlySet<string> | undefined;

  constructor(
    /** Its name in the files of the program. */
    readonly file: string,
    readonly source: ts.SourceFile,
  ) {}

  /** Reads the statements of the module. `find` answers the module of a specifier. */
  link(find: (specifier: ts.StringLiteralLike) => ProgramModule | undefined): void {
    for (const statement of this.source.statements) {
      if (ts.isImportDeclaration(statement)) this.#addImport(statement, find);
      else if (ts.isExportDeclaration(statement)) this.#addExport(statement, find);
      else for (const name of directExportNames(statement)) this.#exports.set(name, localName(statement, name));
    }
    assertRunsAtOnce(this.source, find);
  }

  #request(
    { moduleSpecifier, attributes }: ts.ImportDeclaration | ts.ExportDeclaration,
    find: (specifier: ts.StringLiteralLike) => ProgramModule | undefined,
    names: ModuleRequest["names"],
  ): ProgramModule {
    const module = moduleSpecifier && ts.isStringLiteralLike(moduleSpecifier) ? find(moduleSpecifier) : undefined;
    if (!module || attributes) throw new NoFixedOrder(`${this.file} imports something other than a module of its own`);
    this.requests.push({ module, names });
    return module;
  }

  #addImport(statement: ts.ImportDeclaration, find: Parameters<ProgramModule["link"]>[0]): void {
    const { name, namedBindings } = statement.importClause ?? {};
    const elements = namedBindings && ts.isNamedImports(namedBindings) ? [...namedBindings.elements] : [];
    const asked = elements.map(
      (element) => [element.name.text, nameText(element.propertyName ?? element.name)!] as const,
    );
    if (name) asked.push([name.text, "default"]);
    const namespace = namedBindings && ts.isNamespaceImport(namedBindings) ? namedBindings.name.text : undefined;
    const module = this.#request(statement, find, namespace ? "all" : asked.map(([, exported]) => exported));
    for (const [local, exported] of asked) this.#imports.set(local, { module, name: exported });
    if (namespace) this.#imports.set(namespace, { module, name: undefined });
  }

  #addExport(statement: ts.ExportDeclaration, find: Parameters<ProgramModule["link"]>[0]): void {
    const { exportClause, moduleSpecifier } = statement;
    const elements = exportClause && ts.isNamedExports(exportClause) ? exportClause.elements : undefined;
    const pairs = (elements ?? []).map(
      (element) => [nameText(element.name)!, nameText(element.propertyName ?? element.name)!] as const,
    );
    if (!moduleSpecifier) {
      for (const [exported, local] of pairs) this.#exports.set(exported, local);
      return;
    }
    const module = this.#request(statement, find, elements ? pairs.map(([, name]) => name) : "all");
    for (const [exported, name] of pairs) this.#exports.set(exported, { module, name });
    if (!exportClause) this.#stars.push(module);
    else if (!elements)
      this.#exports.set(nameText((exportClause as ts.NamespaceExport).name)!, { module, name: undefined });
  }

  /** The binding that the export `name` is, or none: there is no such export, or two of them (§16.2.1.7.2.2). */
  binding(name: string, asked: readonly ProgramModule[] = []): ExportedBinding | undefined {
    if (asked.includes(this)) return undefined;
    const own = this.#exports.get(name);
    if (typeof own === "string") {
      const imported = this.#imports.get(own);
      return imported ? bindingOf(imported, [...asked, this]) : this.#ownBinding(own);
    }
    if (own) return bindingOf(own, [...asked, this]);
    if (name === "default") return undefined;
    const found = this.#stars.flatMap((module) => module.binding(name, [...asked, this]) ?? []);
    const [first] = found;
    return found.every(({ module, local }) => module === first!.module && local === first!.local) ? first : undefined;
  }

  /** The names of its namespace object. */
  exportNames(asked: readonly ProgramModule[] = []): readonly string[] {
    if (asked.includes(this)) return [];
    const inherited = this.#stars.flatMap((module) => module.exportNames([...asked, this]));
    const names = new Set([...this.#exports.keys(), ...inherited.filter((name) => name !== "default")]);
    return [...names].filter((name) => this.binding(name) !== undefined);
  }

  #ownBinding(local: string): ExportedBinding {
    this.#changing ??= changingNames(
      this.source,
      new Set([...this.#exports.values()].filter((own) => typeof own === "string")),
    );
    return { module: this, local, changes: this.#changing.has(local) };
  }
}

const NAMESPACE = "*namespace*";

const bindingOf = ({ module, name }: Imported, asked: readonly ProgramModule[]): ExportedBinding | undefined =>
  name === undefined ? { module, local: NAMESPACE, changes: false } : module.binding(name, asked);

/** The name in the module of what `statement` exports as `name`: `export default` can have one of its own, or none. */
function localName(statement: ts.Statement, name: string): string {
  if (name !== "default" || ts.isExportAssignment(statement)) return name === "default" ? "*default*" : name;
  const { name: own } = statement as ts.FunctionDeclaration | ts.ClassDeclaration;
  return own?.text ?? "*default*";
}

/** Whether the code in `node` does not run, or not only, where it stands. */
const runsLater = (node: ts.Node): boolean => opensVarScope(node) || ts.isPropertyDeclaration(node);

/** Those of the module's `names` that code can assign after the module has run. */
function changingNames(source: ts.SourceFile, names: ReadonlySet<string>): ReadonlySet<string> {
  if (/\beval\b/.test(source.text) && hasDynamicScope(source)) return names;
  const changing = new Set<string>();
  const visit = (node: ts.Node, later: boolean): void => {
    if (later)
      for (const { target } of identifierWritesOf(node))
        if (names.has(target.text) && bindingScope(target) === source) changing.add(target.text);
    ts.forEachChild(node, (child) => visit(child, later || runsLater(node)));
  };
  visit(source, false);
  return changing;
}

/** Refuses a module that waits, or that loads another one only when its code gets there. */
function assertRunsAtOnce(
  source: ts.SourceFile,
  find: (specifier: ts.StringLiteralLike) => ProgramModule | undefined,
): void {
  const visit = (node: ts.Node, later: boolean): void => {
    const waits = ts.isAwaitExpression(node) || (ts.isForOfStatement(node) && node.awaitModifier !== undefined);
    if (waits && !later) throw new NoFixedOrder(`${source.fileName} awaits at its top level`);
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [specifier] = node.arguments;
      if (!specifier || !ts.isStringLiteralLike(specifier) || find(specifier))
        throw new NoFixedOrder(`${source.fileName} loads a module by import()`);
    }
    ts.forEachChild(node, (child) => visit(child, later || runsLater(node)));
  };
  if (/\b(?:await|import)\b/.test(source.text)) visit(source, false);
}

/** The entry of a program, with every module that it reaches linked. */
export function moduleGraph({ files, entry, resolutions }: ProgramFiles): ProgramModule {
  const names = new Map(Object.keys(files).map((file) => [normalizeMultiFileName(file), file]));
  const bare = buildBareSpecifierLookup(names);
  const resolved = buildProjectModuleResolutionLookup(resolutions);
  const modules = new Map<string, ProgramModule>();
  const waiting: ProgramModule[] = [];
  const moduleOf = (file: string): ProgramModule => {
    let module = modules.get(file);
    if (!module) {
      module = new ProgramModule(file, parseModule(file, files[file]!));
      modules.set(file, module);
      waiting.push(module);
    }
    return module;
  };
  const root = moduleOf(entry);
  for (let module = waiting.pop(); module; module = waiting.pop()) {
    const { file } = module;
    module.link((specifier) => {
      const found = resolveMultiFileModule(specifier, file, names, bare, resolved);
      return found && moduleOf(names.get(found.resolvedFileName)!);
    });
  }
  return root;
}
