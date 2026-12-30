// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8815) The module graph of an entry file with Node's CommonJS semantics: every CommonJS and JSON file is an ES
// module that loads it on demand (`src/cjs-module-loader.ts`). `resolveAllImports` rewrites `require` to an `import`
// instead; the ordinary pipeline keeps that.
//
// Every module is in the graph, also one that only a call may load. Where ES module evaluation gives Node's load order
// anyway, a file is evaluated as a module (`cjs-load-order.ts`). An ES module that CommonJS requires is evaluated
// with its importers, before the `require` runs: ES modules have no lazy evaluation.

import { mayChangeEnvironment, type OtherNames } from "../cjs-standalone-env-fold.js";
import { cjsExportNames } from "../cjs-export-names.js";
import { CreatedRequire } from "../cjs-created-require.js";
import {
  Aborts,
  applyEdits,
  commonJsFacade,
  type CommonJsLinks,
  cycleLoader,
  esModuleInterop,
  esModuleLoader,
  evaluatedCommonJs,
  freshName,
  jsonLoader,
  linkRequireCalls,
  loadedCommonJs,
  type MainModule,
  PROCESS_IMPORT,
  type RequireUses,
  requireFunction,
  requiredSpecifiers,
  withMainAnswered,
  wrapperEdits,
} from "../cjs-module-loader.js";
import { rewriteCjsRequire } from "../cjs-rewrite.js";
import { wrapperNames } from "../cjs-wrapper-names.js";
import { isPythonFile } from "../compiler/python-files.js";
import { pythonSpecifiers } from "../compiler/python-imports.js";
import { getDefaultEnvironment } from "../env.js";
import { type NodeImportOptions, shippedModule } from "../node-library/shipped-modules.js";
import { linksVm } from "../node-library/vm-methods.js";
import type { ModuleResolver } from "../resolve.js";
import { isWorkerThreadsModule } from "../shared/contracts/thread-host.js";
import { importedCommonJsName } from "../shared/contracts/typed-module.js";
import { ts } from "../ts-api.js";
import { isImportExpression } from "../shared/import-calls.js";
import { DependencyFilenames } from "./dependency-filenames.js";
import { leadingCode } from "./cjs-leading-code.js";
import { isLeftOut } from "./browser-files.js";
import { hasNoWrapperReturn, type LoadedModule, modulesLoadedInOrder } from "./cjs-load-order.js";
import { type KeyedProjectGraph, keyedProjectGraph, projectGuestPaths } from "./keyed-project-graph.js";
import { directExportNames, importSpecifier, packageOfFile, parseModule } from "./module-specifiers.js";

/** The specifier under which a module made for a file imports that file. */
export const MADE_FOR = "cjs:self";
/** The specifier under which a file of a `require` cycle imports the module that stands for it there. */
const CYCLE = "cjs:cycle";

/** The specifier under which an ES module with a `require` of its own imports the loader for `specifier` of it. */
const createdRequireOf = (specifier: string): string => `cjs:require:${specifier}`;

const isJson = (filePath: string): boolean => filePath.endsWith(".json");

function readText(filePath: string): string | undefined {
  try {
    return getDefaultEnvironment().fs!.readFileSync(filePath, "utf-8");
  } catch {
    return undefined;
  }
}

const importedSpecifiers = (source: ts.SourceFile): Set<string> =>
  new Set(source.statements.flatMap((statement) => importSpecifier(statement) ?? []));

/** Only imports added by the require rewrite need CommonJS resolution. */
function rewrittenRequires(source: ts.SourceFile, written: ts.SourceFile): ReadonlySet<string> {
  if (source === written) return new Set<string>();
  const added = importedSpecifiers(written);
  for (const specifier of importedSpecifiers(source)) added.delete(specifier);
  return added;
}

interface LoadedFile extends LoadedModule {
  /** The `require` an ES module creates. */
  readonly createdRequire: CreatedRequire | undefined;
  /** Node runs this file as CommonJS, also where it is an ES module here. */
  readonly startsAsCommonJs: boolean;
  /** This file exports as an ES module but still has its own CommonJS require. */
  readonly commonJsEntry: boolean;
  /** A CommonJS entry may read its guest filename even without any static require calls. */
  readonly entryPaths: CommonJsLinks["paths"];
  /** What an ES module requires, for which it has imports that resolve as a `require` does. */
  readonly requires: ReadonlySet<string>;
  readonly loads: { target: string; leading: boolean }[];
  isTimeless: boolean;
  /** Specifier to module, as `projectResolutions` holds it. */
  readonly imports: Map<string, string>;
  /** What the file requires and the graph has. */
  readonly linked: Set<string>;
}

/** What the program of a graph is, and what it runs in. */
interface ProgramKind extends Pick<NodeImportOptions, "privateFs"> {
  /** Whether a CommonJS entry is an ES module instead, so that its `module.exports` are the exports of the program. */
  readonly exportsEntry?: boolean;
  /** Extra roots for the project's dynamic imports, with a way to report invalid input. */
  readonly dynamic?: { entries: readonly string[]; reject: (message: string) => void };
  /** Whether the program has a system, and with it Node's `fs` and an environment from outside. */
  readonly hasSystem?: boolean;
  /** Whether it has Node's `process`, so that what one file changes of the environment another one reads. */
  readonly hasProcess?: boolean;
}

class CjsLoaderGraph {
  readonly dependencies?: DependencyFilenames;
  private readonly guestPaths?: ReturnType<typeof projectGuestPaths>;
  /** Every module, those made for a file included, after what it imports. */
  readonly files = new Map<string, string>();
  hasDynamicEntries = false;
  private readonly imports = new Map<string, ReadonlyMap<string, string>>();
  private readonly loaded = new Map<string, LoadedFile | undefined>();
  private readonly visited = new Map<string, LoadedFile>();
  /** The files whose imports are being visited: a `require` of one closes a cycle. */
  private readonly open = new Set<string>();
  private needsStaticEntry = false;

  constructor(
    private readonly resolver: ModuleResolver,
    /** The entry of a program whose exports are its own, also if it is CommonJS. */
    private readonly exportingEntry: string | undefined,
    private readonly kind: ProgramKind,
    private readonly rootDir: string,
    /** What is known of the environment. */
    private readonly otherNames: OtherNames,
    private readonly linkEntryRequires = true,
  ) {
    if (!resolver.browserFiles && (kind.hasSystem || kind.privateFs)) {
      if (kind.privateFs && kind.hasProcess) this.dependencies = new DependencyFilenames();
      this.guestPaths = projectGuestPaths(rootDir, resolver, this.dependencies);
    }
  }

  readonly canonicalize = (filePath: string): string => this.resolver.canonicalize(filePath);
  readonly getResolvedImports = (filePath: string): ReadonlyMap<string, string> =>
    this.imports.get(filePath) ?? new Map();

  /**
   * A static ES dependency, even a transitive one, evaluates before the entry body.
   * Mixing it with deferred CommonJS reads can reverse their order. Keep the
   * established static entry rewrite for such graphs, including its import edges.
   */
  build(entry: string): { modules: CjsLoaderGraph; entryModule: string | undefined } {
    const entryModule = this.importTarget(entry);
    if (this.needsStaticEntry) {
      return new CjsLoaderGraph(this.resolver, entry, this.kind, this.rootDir, this.otherNames, false).build(entry);
    }
    if (this.visited.has(entry)) {
      if (this.kind.dynamic) this.addDynamicEntries(entry, this.kind.dynamic);
      this.emitCommonJs(entry);
    }
    return { modules: this, entryModule };
  }

  private emitCommonJs(entry: string): void {
    const inOrder = modulesLoadedInOrder(entry, this.visited);
    const first = this.visited.get(entry)!;
    const emit = (filePath: string, paths: CommonJsLinks["paths"]) => {
      const { source, imports, linked, loads } = this.visited.get(filePath)!;
      // Only a sole eager CommonJS file (possibly imported by an ES entry)
      // can inspect an inherited property before another user file runs.
      const freshModule =
        inOrder.has(filePath) &&
        this.visited.size === (filePath === entry ? 1 : 2) &&
        (filePath === entry || (!first.isCommonJs && first.loads[0]?.target === filePath)) &&
        loads.length === 0;
      const links = {
        linked,
        main: first.startsAsCommonJs ? this.mainModule(entry, filePath) : undefined,
        freshModule,
        paths,
      };
      const text = inOrder.has(filePath)
        ? evaluatedCommonJs(source, links)
        : loadedCommonJs(source, links, imports.has(CYCLE) ? CYCLE : undefined);
      this.files.set(filePath, text);
    };
    // Local wrappers reserve their require.resolve answers before dependencies get names.
    // Replacing an existing entry in files keeps the original module order.
    const external: string[] = [];
    for (const [filePath, { source, isCommonJs }] of this.visited) {
      if (!isCommonJs || isJson(filePath)) continue;
      const paths = this.guestPaths?.(filePath, source.text);
      if (this.dependencies && !paths) external.push(filePath);
      else emit(filePath, paths);
    }
    if (!this.dependencies) return;
    const seeded = typeof this.kind.privateFs === "object" ? Object.keys(this.kind.privateFs) : [];
    this.dependencies.assign(this.canonicalize(this.rootDir), this.visited, seeded);
    for (const filePath of external) {
      const filename = this.dependencies.names.get(filePath);
      emit(filePath, filename ? { filename, resolve: () => undefined } : undefined);
    }
  }

  /** Keep these out of the eager load order. Prepared import() evaluates each reachable root on demand. */
  private addDynamicEntries(entry: string, { entries, reject }: NonNullable<ProgramKind["dynamic"]>): void {
    const hasImport = (node: ts.Node): boolean => isImportExpression(node) || !!ts.forEachChild(node, hasImport);
    const needed = [...this.visited.values()].some(({ source }) => hasImport(source));
    for (const name of new Set(entries)) {
      const path = /^\.{1,2}\//.test(name) && this.resolver.resolve(name, entry, "esm-import");
      const file = path && this.load(path);
      if (!path || !file || file.isCommonJs || /\.d\.[cm]?ts$/.test(path)) {
        reject("Expected a relative ES module for dynamicEntries: " + name);
      } else if (needed) {
        this.hasDynamicEntries = true;
        this.visit(path);
        // The virtual checker sees neither the package's type nor a static import of this file.
        // Mark a side-effect-only module at the end so existing source locations stay intact.
        if (!ts.isExternalModule(file.source)) this.files.set(path, this.files.get(path)! + "\nexport {};");
      }
    }
  }

  /**
   * What `require.main` is in the file, where `entry` is CommonJS. A command runs its entry; the exports of any other
   * program are for its host, which loads the entry as a library.
   */
  private mainModule(entry: string, filePath: string): MainModule | undefined {
    if (this.exportingEntry !== undefined && !this.kind.hasSystem) return undefined;
    return { isThisFile: filePath === entry, filename: this.guestPaths?.(entry)?.filename };
  }

  /** The module that `import … from` the file reaches. */
  private importTarget(filePath: string, importedAs?: string): string | undefined {
    if (isPythonFile(filePath)) return this.addPython(filePath);
    const file = this.visit(filePath, importedAs);
    if (!file?.isCommonJs) return file && filePath;
    return this.addModule(importedCommonJsName(filePath), filePath, () =>
      commonJsFacade(MADE_FOR, this.exportNames(filePath)),
    );
  }

  /** (#9504) A Python file, with the TypeScript files it imports. */
  private addPython(filePath: string): string | undefined {
    if (this.files.has(filePath)) return filePath;
    const text = readText(filePath);
    if (text === undefined) return undefined;
    this.files.set(filePath, text);
    const imports = new Map<string, string>();
    this.imports.set(filePath, imports);
    for (const specifier of pythonSpecifiers(text)) {
      const target = this.resolver.resolve(specifier, filePath);
      const module = target === null ? undefined : this.importTarget(target);
      if (module !== undefined) imports.set(specifier, module);
    }
    return filePath;
  }

  /** The module whose loader `require` of the file calls. */
  private requireTarget(filePath: string): string | undefined {
    const file = this.visit(filePath);
    if (!file) return undefined;
    if (file.isCommonJs) return this.open.has(filePath) ? this.cycleTarget(file) : filePath;
    const names = new Set(file.source.statements.flatMap((statement) => [...directExportNames(statement)]));
    const module =
      names.has("default") && !names.has("__esModule")
        ? this.addModule(`${filePath}.__interop.js`, filePath, () => esModuleInterop(MADE_FOR))
        : filePath;
    return this.addModule(`${filePath}.__require.js`, module, () =>
      esModuleLoader(MADE_FOR, names.has("module.exports")),
    );
  }

  private cycleTarget({ source, imports }: LoadedFile): string {
    const module = `${source.fileName}.__cycle.js`;
    this.files.set(module, cycleLoader);
    imports.set(CYCLE, module);
    return module;
  }

  /** A module made for another, `target`, which it imports as {@link MADE_FOR}. */
  private addModule(filePath: string, target: string, text: () => string): string {
    if (!this.files.has(filePath)) {
      this.files.set(filePath, text());
      this.imports.set(filePath, new Map([[MADE_FOR, target]]));
    }
    return filePath;
  }

  /** Adds the file after what it imports; a file reached again on the way there is left to the visit under way. */
  private visit(filePath: string, importedAs?: string): LoadedFile | undefined {
    const file = this.load(filePath, importedAs);
    if (!file || this.visited.has(filePath)) return file;
    // Only the selected graph should resolve ES imports and report diagnostics.
    // Dynamic roots and their dependencies run later, after the entry graph is fixed.
    if (
      !file.isCommonJs &&
      !this.hasDynamicEntries &&
      this.exportingEntry &&
      this.visited.get(this.exportingEntry)?.commonJsEntry
    ) {
      this.needsStaticEntry = true;
      return file;
    }
    this.visited.set(filePath, file);
    this.open.add(filePath);
    if (file.isCommonJs) this.linkRequires(filePath, file);
    else this.linkImports(filePath, file);
    this.open.delete(filePath);
    this.imports.set(filePath, file.imports);
    const { createdRequire, source } = file;
    let text = source.text;
    if (createdRequire) text = createdRequire.link(this.linkLoaders(createdRequire, filePath, file));
    else if (file.commonJsEntry || file.entryPaths) text = this.linkEntry(filePath, file);
    // A program's own ES modules import `process` themselves; `build` writes the CommonJS files.
    const readsProcess = !file.isCommonJs && packageOfFile(filePath) && wrapperNames(source).readsProcess;
    this.files.set(filePath, readsProcess ? `${text}\n${PROCESS_IMPORT}` : text);
    return file;
  }

  /** The file that `find` has for `specifier`, or the one that a package names in its place for a page. */
  private resolve(specifier: string, filePath: string, find: (specifier: string) => string | null): string | null {
    const { browserFiles } = this.resolver;
    return browserFiles ? browserFiles.resolve(specifier, filePath, find) : find(specifier);
  }

  private supplies(specifier: string): boolean {
    const { hasSystem, privateFs, hasProcess } = this.kind;
    if (hasSystem && isWorkerThreadsModule(specifier)) return true;
    return shippedModule(specifier, hasSystem === true, privateFs, hasProcess) !== undefined;
  }

  private resolveRequire(specifier: string, filePath: string): string | null {
    return this.resolve(specifier, filePath, (from) => this.resolver.resolveRequire(from, filePath));
  }

  private linkImports(filePath: string, { source, imports, loads, requires }: LoadedFile): void {
    for (const specifier of importedSpecifiers(source)) {
      // As with require, leave Node builtins for joinNodeModules before disk lookup can find a namesake.
      // A web project resolves its packages and browser replacements first.
      if (!this.resolver.browserFiles && this.supplies(specifier)) continue;
      const target = this.resolve(specifier, filePath, (from) =>
        requires.has(specifier)
          ? this.resolver.resolveRequireInModule(from, filePath)
          : this.resolver.resolve(from, filePath, "esm-import"),
      );
      if (target === null) continue;
      const module = this.importTarget(target, specifier);
      if (module === undefined) continue;
      imports.set(specifier, module);
      if (this.visited.has(target)) loads.push({ target, leading: true });
    }
  }

  /** Keep literal requires left by the export rewrite, including calls inside functions, at their use sites. */
  private linkEntry(filePath: string, file: LoadedFile): string {
    const { source } = file;
    // A computed call such as require(__filename) must not become a static import of a guest path.
    const names = wrapperNames(source);
    const paths = wrapperEdits(names, file.entryPaths);
    if (!file.commonJsEntry) return paths.length ? applyEdits(source.text, paths) : source.text;
    const { requires } = names;
    const uses = { requires, passesRequire: false, passedSpecifiers: new Set<string>() };
    const linked = this.linkLoaders(uses, filePath, file);
    const missing = freshName(source, "__cjs_missing");
    const { imports, edits, loaders } = linkRequireCalls(source, requires, linked, missing);
    if (requires.some(({ specifier }) => !linked.has(specifier))) {
      imports.push(requireFunction(missing, uses, loaders, new Aborts(source)));
    }
    return applyEdits(source.text, [...edits, ...paths]) + "\n" + imports.join("");
  }

  /** Modules whose loaders an ES module imports to call as a require. */
  private linkLoaders(uses: RequireUses, filePath: string, file: LoadedFile): Map<string, string> {
    const { imports, loads } = file;
    const linked = new Map<string, string>();
    const modules = this.requiredModules(uses, filePath, file.commonJsEntry ? file.source : undefined);
    for (const [specifier, target] of modules) {
      linked.set(specifier, target === null ? specifier : createdRequireOf(specifier));
      if (target === null) continue;
      imports.set(createdRequireOf(specifier), this.requireTarget(target)!);
      loads.push({ target, leading: false });
    }
    return linked;
  }

  /** What the graph has of the modules a file requires: its file, or null for one that `joinNodeModules` adds. */
  private requiredModules(
    uses: RequireUses,
    filePath: string,
    source?: ts.SourceFile,
  ): ReadonlyMap<string, string | null> {
    const modules = new Map<string, string | null>();
    for (const specifier of requiredSpecifiers(uses)) {
      const target = this.resolveRequire(specifier, filePath);
      if (target !== null && this.load(target, specifier)) modules.set(specifier, target);
      else if (this.supplies(specifier) || linksVm(specifier, source)) modules.set(specifier, null);
    }
    return modules;
  }

  private linkRequires(filePath: string, file: LoadedFile): void {
    const { source, imports, linked, loads } = file;
    const modules = this.requiredModules(wrapperNames(source), filePath, source);
    for (const [specifier, target] of modules) if (target === null) linked.add(specifier);
    const leading = leadingCode(source, (specifier) => modules.has(specifier));
    file.isTimeless = leading.isWholeFile;
    // The leading ones first: ES modules are evaluated in the order of their imports.
    for (const specifier of new Set([...leading.specifiers, ...modules.keys()])) {
      const target = modules.get(specifier);
      if (!target) continue;
      imports.set(specifier, this.requireTarget(target)!);
      linked.add(specifier);
      loads.push({ target, leading: leading.specifiers.has(specifier) });
    }
  }

  /** Only a linked import or require supplies a name. The re-export lexer can also visit shadowed calls. */
  private load(filePath: string, linkedAs?: string): LoadedFile | undefined {
    if (!this.loaded.has(filePath)) this.loaded.set(filePath, this.loadNew(filePath));
    const file = this.loaded.get(filePath);
    if (file && linkedAs) this.dependencies?.resolved(linkedAs, filePath);
    return file;
  }

  private loadNew(filePath: string): LoadedFile | undefined {
    const source = this.read(filePath);
    if (source === undefined) return undefined;
    const commonJs = this.isCommonJs(filePath, source);
    // A return exits the wrapper, preserving module.exports and skipping subsequent requires.
    const entry = commonJs && filePath === this.exportingEntry && hasNoWrapperReturn(source);
    const isCommonJs = commonJs && !entry;
    const commonJsEntry = entry && this.linkEntryRequires;
    const createdRequire = isCommonJs ? undefined : CreatedRequire.of(source);
    // The rewrite exports no names of a file that uses `module` as a value, as `require.main === module` does.
    const answered = entry ? withMainAnswered(source, this.mainModule(filePath, filePath)) : source.text;
    // Node has no other `require` in an ES module, but TypeScript and bundlers do.
    const text =
      isCommonJs || createdRequire ? source.text : rewriteCjsRequire(answered, { linkMembers: commonJsEntry });
    const written = text === source.text ? source : parseModule(filePath, text);
    return {
      source: written,
      isCommonJs,
      startsAsCommonJs: commonJs,
      entryPaths: entry ? this.guestPaths?.(filePath, text) : undefined,
      commonJsEntry: commonJsEntry && text.includes("require") && wrapperNames(written).requires.length > 0,
      createdRequire,
      requires: rewrittenRequires(source, written),
      loads: [],
      isTimeless: false,
      imports: new Map(),
      linked: new Set(),
    };
  }

  private read(filePath: string): ts.SourceFile | undefined {
    const text = isLeftOut(filePath) ? "" : readText(filePath);
    if (text === undefined || isPythonFile(filePath)) return undefined;
    if (isJson(filePath)) return parseModule(filePath, jsonLoader(text));
    return parseModule(filePath, this.resolver.foldEnvironment(text, this.otherNames));
  }

  /** As Node tells them apart; a TypeScript file keeps its `import`s and is an ES module here. */
  private isCommonJs(filePath: string, source: ts.SourceFile): boolean {
    if (/\.(mjs|[cm]?tsx?)$/.test(filePath)) return false;
    if (/\.(cjs|json)$/.test(filePath)) return true;
    return !ts.isExternalModule(source) && this.resolver.packageType(filePath) !== "module";
  }

  private exportNames(filePath: string, seen = new Set<string>()): ReadonlySet<string> {
    const file = seen.has(filePath) ? undefined : this.load(filePath);
    seen.add(filePath);
    // Node looks for no names in JSON, also where a file re-exports it.
    if (!file?.isCommonJs || isJson(filePath)) return new Set();
    const { names, reexports } = cjsExportNames(file.source);
    const all = new Set(names);
    for (const specifier of reexports) {
      const target = this.resolveRequire(specifier, filePath);
      if (target !== null) for (const name of this.exportNames(target, seen)) all.add(name);
    }
    return all;
  }
}

/**
 * The graph `entryFile` imports, keyed as {@link keyedProjectGraph} keys it. `fileKeys` takes the entry to the module
 * that evaluates it, which for a CommonJS entry is the one that loads it.
 */
export function resolveCjsLoaderGraph(
  entryFile: string,
  rootDir: string,
  resolver: ModuleResolver,
  kind: ProgramKind = {},
): KeyedProjectGraph {
  const { exportsEntry, hasSystem, hasProcess } = kind;
  const entry = resolver.canonicalize(entryFile);
  const graphWith = (otherNames: OtherNames) =>
    new CjsLoaderGraph(resolver, exportsEntry ? entry : undefined, kind, rootDir, otherNames).build(entry);
  let built = graphWith(hasSystem ? "unknown" : "absent");
  // Only the whole graph tells, and few programs do.
  if (hasProcess && !hasSystem && [...built.modules.files.values()].some(mayChangeEnvironment))
    built = graphWith("unknown");
  const { modules, entryModule } = built;
  const graph = keyedProjectGraph(modules.files, rootDir, modules, modules.hasDynamicEntries);
  if (entryModule !== undefined) graph.fileKeys.set(entry, graph.fileKeys.get(entryModule)!);
  return modules.dependencies?.names.size ? { ...graph, dependencyFilenames: modules.dependencies.names } : graph;
}
