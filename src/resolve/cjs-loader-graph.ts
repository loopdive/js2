// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8815) The module graph of an entry file with Node's CommonJS semantics: every CommonJS and JSON file is an ES
// module that loads it on demand (`src/cjs-module-loader.ts`). `resolveAllImports` rewrites `require` to an `import`
// instead; the ordinary pipeline keeps that.
//
// Every module is in the graph, also one that only a call may load. Where ES module evaluation gives Node's load order
// anyway, a file is evaluated as a module (`cjs-load-order.ts`). An ES module that CommonJS requires is evaluated
// with its importers, before the `require` runs: ES modules have no lazy evaluation.

import * as path from "path";
import { mayChangeEnvironment, type OtherNames } from "../cjs-standalone-env-fold.js";
import { syntaxErrors } from "../checker/source-program.js";
import { cjsExportNames } from "../cjs-export-names.js";
import { FILES_SPECIFIER, NO_FILES, type ProgramModule, runTimeFiles } from "../shared/cjs-run-time-files.js";
import { CreatedRequire } from "../cjs-created-require.js";
import {
  Aborts,
  applyEdits,
  commonJsFacade,
  type CommonJsLinks,
  cycleLoader,
  esModuleInterop,
  esModuleLoader,
  requiredEsModule,
  evaluatedCommonJs,
  freshName,
  jsonLoader,
  linkRequireCalls,
  loadedCommonJs,
  strictnessOf,
  type MainModule,
  PROCESS_IMPORT,
  type RequireUses,
  requireFunction,
  requiredSpecifiers,
  withMainAnswered,
  wrapperEdits,
} from "../cjs-module-loader.js";
import { rewriteCjsRequire } from "../cjs-rewrite.js";
import { needsWrapper, withoutWrapperDeclarations, wrapperNames } from "../cjs-wrapper-names.js";
import { FILE_MODULES } from "../node-library/shipped-modules.js";
import { isPythonFile } from "../compiler/python-files.js";
import { pythonSpecifiers } from "../compiler/python-imports.js";
import { getDefaultEnvironment } from "../env.js";
import type { ModuleResolver } from "../resolve.js";
import { addsVar, annexBBlockFunctions } from "../shared/annexb-block-functions.js";
import { importExpressions, literalSpecifier } from "../shared/import-calls.js";
import { type RequiredPart, requiredSpecifier, writtenSpecifier } from "../shared/contracts/required-specifier.js";
import { importedCommonJsName } from "../shared/contracts/typed-module.js";
import { ts } from "../ts-api.js";
import { type ProgramKind as CommandKind, supplies } from "./cjs-command.js";
import { DependencyFilenames } from "./dependency-filenames.js";
import { leadingCode } from "./cjs-leading-code.js";
import { isLeftOut } from "./browser-files.js";
import { hasNoWrapperReturn, type LoadedModule, modulesLoadedInOrder } from "./cjs-load-order.js";
import { type KeyedProjectGraph, keyedProjectGraph, projectGuestPaths } from "./keyed-project-graph.js";
import { filesAt, nameBeside, packageText, pathMadeOf, pathsRequired } from "./package-data.js";
import { loadsTexts, requiredInTexts, textModules, TEXTS_SPECIFIER } from "./module-texts.js";
import { directExportNames, importedNames, importSpecifier, packageOfFile, parseModule } from "./module-specifiers.js";

/** The specifier under which a module made for a file imports that file. */
export const MADE_FOR = "cjs:self";
/** The specifier under which a file of a `require` cycle imports the module that stands for it there. */
const CYCLE = "cjs:cycle";

/** The specifier under which a file imports the loader for a `specifier` that it may also import. */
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

/** What a file's statements import by name of `specifier`. */
const namesImportedFrom = (source: ts.SourceFile, specifier: string): string[] =>
  source.statements.flatMap((statement) => (importSpecifier(statement) === specifier ? importedNames(statement) : []));

/** A computed specifier names no file here. */
const laterSpecifiersOf = (source: ts.SourceFile): Set<string> =>
  new Set(importExpressions(source).flatMap((call) => literalSpecifier(call)?.text ?? []));

const exportedNames = (source: ts.SourceFile): Set<string> =>
  new Set(source.statements.flatMap((statement) => [...directExportNames(statement)]));

/** (#10231) Whether a sloppy file binds the function of a block outside of it too, which the top of a module cannot. */
const bindsBlockFunction = (source: ts.SourceFile): boolean => annexBBlockFunctions(source).some(addsVar);

/**
 * What a name in the program's texts requires: a module of the graph, null for one of Node's. Undefined where the program
 * can't say: files mean different modules by it, or its module can't be loaded.
 */
type TextModule = string | null | undefined;

interface ModuleImports {
  readonly text: string;
  /** What the file's `import` and `export` statements name. */
  readonly specifiers: ReadonlySet<string>;
  /** What the literal `import()` calls of the file name: modules that run when such a call does. */
  readonly laterSpecifiers: ReadonlySet<string>;
  readonly readsProcess: boolean;
}
export type PreviousImports = Map<string, ModuleImports>;
interface LoadedFile extends LoadedModule, ModuleImports {
  /** The `require` an ES module creates. */
  readonly createdRequire: CreatedRequire | undefined;
  /** Node runs this file as CommonJS, also where it is an ES module here. */
  readonly startsAsCommonJs: boolean;
  /** This file exports as an ES module but still has its own CommonJS require. */
  readonly commonJsEntry: boolean;
  /** The default of this ES module is the `module.exports` that the file writes. */
  readonly writesWhole: boolean;
  /** See {@link CjsLoaderGraph.pathsRead}. */
  readonly entryPaths: CommonJsLinks["paths"];
  readonly loads: { target: string; leading: boolean }[];
  isTimeless: boolean;
  /** Specifier to module, as `projectResolutions` holds it. */
  readonly imports: Map<string, string>;
  /** As in {@link CommonJsLinks}. */
  readonly linked: Map<string, string>;
}

interface ProgramKind extends CommandKind {
  readonly previous?: PreviousImports;
  readonly current?: PreviousImports;
}

/** The main file that each folder of these modules names in its package.json, by the name of the folder in the program. */
function mainsOf(modules: readonly ProgramModule[]): Map<string, string> {
  const mains = new Map<string, string>();
  const seen = new Set<string>();
  for (const { filename, specifier } of modules) {
    let folder = path.dirname(specifier);
    let known = path.posix.dirname(filename);
    while (!seen.has(known) && (known === "/" || path.basename(folder) === path.posix.basename(known))) {
      seen.add(known);
      const main = mainIn(folder);
      if (main !== undefined) mains.set(known, main);
      folder = path.dirname(folder);
      known = path.posix.dirname(known);
    }
  }
  return mains;
}

function mainIn(folder: string): string | undefined {
  try {
    const { main } = JSON.parse(readText(path.join(folder, "package.json"))?.replace(/^\uFEFF/, "") ?? "{}");
    return typeof main === "string" ? main : undefined;
  } catch {
    return undefined;
  }
}

class CjsLoaderGraph {
  readonly dependencies?: DependencyFilenames;
  private readonly guestPaths?: ReturnType<typeof projectGuestPaths>;
  private filesModuleName?: string;
  /** The modules of Node that the program itself imports or requires. */
  private readonly usedOfNode = new Set<string>();
  /** The files that an ES module imports, or an `import()`: for Node, no module has loaded them. */
  private readonly imported = new Set<string>();
  /** Every module, those made for a file included, after what it imports. */
  readonly files = new Map<string, string>();
  private readonly imports = new Map<string, ReadonlyMap<string, string>>();
  private readonly loaded = new Map<string, LoadedFile | undefined>();
  private readonly visited = new Map<string, LoadedFile>();
  /** The members that files compiled to CommonJS import by name of a CommonJS file. */
  private readonly membersRead = new Map<string, Set<string>>();
  /** The files whose imports are being visited: a `require` of one closes a cycle. */
  private readonly open = new Set<string>();
  private needsStaticEntry = false;
  /** The modules that startup runs are all visited: what follows only runs when an `import()` asks for it. */
  private isStartupComplete = false;
  /** A late module imports the CommonJS entry, and has to find the names in it that Node does. */
  private isEntryImported = false;
  /** What the packages read of their own files, by the names that the program has for those. */
  readonly packageData: Record<string, string> = {};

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
   * An ES dependency, even a transitive one, evaluates before the entry body.
   * Mixing it with deferred CommonJS reads can reverse their order. Keep the
   * established static entry rewrite for such graphs, including its import edges.
   */
  build(entry: string): { modules: CjsLoaderGraph; entryModule: string | undefined } {
    const entryModule = this.importTarget(entry);
    if (this.needsStaticEntry) {
      return new CjsLoaderGraph(this.resolver, entry, this.kind, this.rootDir, this.otherNames, false).build(entry);
    }
    this.isStartupComplete = true;
    // The map grows by what these modules import and call for in turn.
    for (const [filePath, file] of this.visited) this.linkLater(filePath, file);
    const loaders = this.usedOfNode.has("module") ? this.filesThatLoadTexts() : [];
    const inTexts = new Map<string, TextModule>();
    if (loaders.length > 0)
      for (const [filePath, file] of this.visited) {
        this.linkTexts([filePath, ...loaders], file, inTexts);
        this.linkLater(filePath, file);
      }
    // The entry is then CommonJS as any other file.
    if (this.isEntryImported)
      return new CjsLoaderGraph(this.resolver, undefined, this.kind, this.rootDir, this.otherNames).build(entry);
    if (this.visited.has(entry)) this.emitCommonJs(entry);
    if (this.filesModuleName !== undefined) this.writeFilesModule();
    if (loaders.length > 0) this.writeTextModules(loaders, inTexts);
    return { modules: this, entryModule };
  }

  private linkLater(filePath: string, file: LoadedFile): void {
    for (const specifier of file.laterSpecifiers)
      if (!file.imports.has(specifier)) this.linkImport(filePath, file, specifier);
  }

  private filesThatLoadTexts(): readonly string[] {
    return [...this.visited].filter(([, file]) => loadsTexts(file)).map(([filePath]) => filePath);
  }

  /** Adds to `linked` what code in the texts of a file requires. `places`: the file, and those that load such texts. */
  private linkTexts(places: readonly string[], { source }: LoadedFile, linked: Map<string, TextModule>): void {
    for (const specifier of requiredInTexts(source))
      for (const place of places) {
        const target = this.resolveRequire(specifier, place);
        if (target === null && !this.getsOfNode(specifier)) continue;
        const module = target === null ? null : this.textTarget(target, specifier);
        const isSame = !linked.has(specifier) || linked.get(specifier) === module;
        linked.set(specifier, isSame ? module : undefined);
      }
  }

  /** An ES module would run when the program starts, not when a text requires it. */
  private textTarget(filePath: string, requiredAs: string): string | undefined {
    const isCommonJs = this.canStart(filePath, requiredAs) && this.load(filePath)?.isCommonJs;
    return isCommonJs ? this.requireTarget(filePath) : undefined;
  }

  private writeTextModules(loaders: readonly string[], linked: ReadonlyMap<string, TextModule>): void {
    const module = this.nameInFolder("__cjs_texts.js");
    const files = new Map([...linked].filter((entry): entry is [string, string] => typeof entry[1] === "string"));
    const ofNode = [...linked.keys()].filter((specifier) => linked.get(specifier) === null);
    this.files.set(module, textModules([...files.keys()], ofNode));
    this.imports.set(module, files);
    for (const filePath of loaders) {
      this.files.set(filePath, `${this.files.get(filePath)}\nimport ${JSON.stringify(TEXTS_SPECIFIER)};\n`);
      this.visited.get(filePath)!.imports.set(TEXTS_SPECIFIER, module);
    }
  }

  /** A path in the program's folder, like `name`, that no file has. */
  private nameInFolder(name: string): string {
    const folder = this.canonicalize(this.rootDir);
    while (readText(path.join(folder, name)) !== undefined) name = `_${name}`;
    return path.join(folder, name);
  }

  /** The module that looks for files when the program runs. */
  private get filesModule(): string {
    return (this.filesModuleName ??= this.nameInFolder("__cjs_files.js"));
  }

  /** Lets a file with these `imports` look for files when the program runs, if it has any then. */
  private fileFinder({ imports }: LoadedFile): CommonJsLinks["findsFiles"] {
    if (!this.guestPaths) return undefined;
    return () => {
      imports.set(FILES_SPECIFIER, this.filesModule);
      this.files.set(this.filesModule, "");
    };
  }

  /** Whether `joinNodeModules` gives the program the module that a file of it names. */
  private getsOfNode(specifier: string): boolean {
    if (!supplies(specifier, this.kind)) return false;
    this.usedOfNode.add(specifier.replace(/^node:/, ""));
    return true;
  }

  private writeFilesModule(): void {
    if (![...FILE_MODULES].some((name) => this.usedOfNode.has(name))) {
      this.files.set(this.filesModule, NO_FILES);
      return;
    }
    const names = this.dependencies?.names;
    const modules = [...this.visited.keys()].flatMap((specifier) => {
      const filename = this.guestPaths?.(specifier)?.filename ?? names?.get(specifier);
      return filename === undefined ? [] : [{ filename, specifier, isData: isJson(specifier) }];
    });
    this.files.set(this.filesModule, runTimeFiles(modules, mainsOf(modules)));
    this.imports.set(this.filesModule, new Map(modules.map(({ specifier }) => [specifier, specifier])));
  }

  private emitCommonJs(entry: string): void {
    const inOrder = modulesLoadedInOrder(entry, this.visited);
    const first = this.visited.get(entry)!;
    const emit = (filePath: string, paths: CommonJsLinks["paths"]) => {
      const file = this.visited.get(filePath)!;
      const { source, imports, linked, loads } = file;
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
        parent: this.parentOf(filePath, entry),
        freshModule,
        findsFiles: this.fileFinder(file),
        computed: this.computedNames(filePath, source, paths?.filename),
        paths: paths && { ...paths, readsFolder: (use: ts.Node) => this.takeData(filePath, paths.filename, use) },
      };
      const text =
        inOrder.has(filePath) && !bindsBlockFunction(source)
          ? evaluatedCommonJs(source, links)
          : loadedCommonJs(source, links, imports.has(CYCLE) ? CYCLE : undefined);
      this.files.set(filePath, text);
    };
    // Local wrappers reserve their require.resolve answers before dependencies get names.
    // Replacing an existing entry in files keeps the original module order.
    const later = new Set<string>();
    for (const [filePath, file] of this.visited) {
      if (!file.isCommonJs || isJson(filePath)) continue;
      const paths = this.guestPaths?.(filePath, file.text);
      if (!this.dependencies) emit(filePath, paths);
      else if (!paths) later.add(filePath);
      else {
        const resolve = (specifier: string) => {
          const found = paths.resolve(specifier);
          if (found === undefined) later.add(filePath);
          return found;
        };
        emit(filePath, { ...paths, resolve });
      }
    }
    if (!this.dependencies) return;
    const seeded = typeof this.kind.privateFs === "object" ? Object.keys(this.kind.privateFs) : [];
    this.dependencies.assign(this.canonicalize(this.rootDir), this.visited, seeded);
    for (const filePath of later) emit(filePath, this.dependentPaths(filePath, this.dependencies.names));
  }

  /**
   * What a file requires by a path made from its folder, to that path as the program makes it. There is none where the
   * program's folders end below the file's: `/` has no parent folder.
   */
  private computedNames(filePath: string, source: ts.SourceFile, filename = "/"): CommonJsLinks["computed"] {
    const [folder, known] = [path.dirname(filePath), path.posix.dirname(filename)];
    const made = pathsRequired(source, known);
    return new Map(
      pathsRequired(source, folder).map((name, index) => {
        const isSame = path.relative(folder, name) === path.posix.relative(known, made[index]!);
        return [name, isSame ? made[index] : undefined];
      }),
    );
  }

  /** Gives the program the texts that the file, which it knows as `filename`, names from its folder at `dirname`. */
  private takeData(filePath: string, filename: string, dirname: ts.Node): void {
    if (!this.kind.privateFs) return;
    for (const target of filesAt(pathMadeOf(dirname, path.dirname(filePath)), filePath)) {
      const name = nameBeside(filename, filePath, target, this.canonicalize);
      const text = name && packageText(target);
      if (name && text !== undefined) this.packageData[name] = text;
    }
  }

  /** The paths a file reads once the dependencies have names: only a file of the program has one (#10792). */
  private dependentPaths(filePath: string, names: ReadonlyMap<string, string>): CommonJsLinks["paths"] {
    const local = this.guestPaths?.(filePath);
    const filename = local?.filename ?? names.get(filePath);
    if (filename === undefined) return undefined;
    const resolve = (specifier: string) => {
      const known = local?.resolve(specifier);
      const target = known ?? this.resolver.resolveRequire(specifier, filePath);
      if (known !== undefined || target === null) return known;
      // A file of the same package has its name beside this one, also where nothing loads it.
      return names.get(target) ?? nameBeside(filename, filePath, target, this.canonicalize);
    };
    return { filename, resolve };
  }

  /**
   * What `require.main` is in the file, where `entry` is CommonJS. A command runs its entry; the exports of any other
   * program are for its host, which loads the entry as a library.
   */
  private mainModule(entry: string, filePath: string): MainModule | undefined {
    if (this.exportingEntry !== undefined && !this.kind.hasSystem) return undefined;
    return { isThisFile: filePath === entry, filename: this.guestPaths?.(entry)?.filename };
  }

  private parentOf(filePath: string, entry: string): CommonJsLinks["parent"] {
    if (filePath === entry) return this.mainModule(entry, filePath) && null;
    return this.imported.has(filePath) ? undefined : "module";
  }

  /** The module that `import … from` the file reaches. */
  private importTarget(filePath: string, importedAs?: string): string | undefined {
    if (isPythonFile(filePath)) return this.addPython(filePath);
    const file = this.visit(filePath, importedAs);
    if (!file?.isCommonJs) return file && filePath;
    return this.addModule(importedCommonJsName(filePath), filePath, () => this.facadeOf(filePath));
  }

  private facadeOf(filePath: string, members: ReadonlySet<string> = new Set()): string {
    return commonJsFacade(MADE_FOR, this.exportNames(filePath), members, this.kind.hasSystem || this.kind.hasProcess);
  }

  /** What a file that compiles to CommonJS imports by name is a member of `module.exports`, also if the lexer misses it. */
  private readMembers(filePath: string, file: LoadedFile, specifier: string, target: string): void {
    const facade = importedCommonJsName(target);
    if (!this.files.has(facade) || !this.compilesToCommonJs(filePath)) return;
    const names = namesImportedFrom(file.source, specifier);
    if (names.length === 0) return;
    const members = new Set([...(this.membersRead.get(target) ?? []), ...names]);
    this.membersRead.set(target, members);
    this.files.set(facade, this.facadeOf(target, members));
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
    return this.addModuleOfRequired(filePath, file, "__require", esModuleLoader);
  }

  /** The module whose default is what `require` of the file gives. */
  private wholeTarget(filePath: string, requiredAs: string): string | undefined {
    const file = this.visit(filePath, requiredAs);
    return file && !file.isCommonJs && !file.source.isDeclarationFile
      ? this.addModuleOfRequired(filePath, file, "__required", requiredEsModule)
      : this.importTarget(filePath, requiredAs);
  }

  /** A module that `make` writes for a `require` of an ES module. */
  private addModuleOfRequired(filePath: string, file: LoadedFile, kind: string, make: typeof esModuleLoader): string {
    const names = exportedNames(file.source);
    const whole = file.writesWhole ? "default" : names.has("module.exports") ? "module.exports" : undefined;
    const module =
      whole === undefined && names.has("default") && !names.has("__esModule")
        ? this.addModule(`${filePath}.__interop.js`, filePath, () => esModuleInterop(MADE_FOR))
        : filePath;
    return this.addModule(`${filePath}.${kind}.js`, module, () => make(MADE_FOR, whole));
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
    // The entry is already in visited when we reach a dependency. Only the
    // selected graph should resolve ES imports and report their diagnostics.
    if (
      !file.isCommonJs &&
      !this.isStartupComplete &&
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
    const { createdRequire, readsProcess } = file;
    let text = file.text;
    if (createdRequire) {
      const linked = this.linkLoaders(createdRequire, filePath, file);
      text = createdRequire.link({ linked, paths: file.entryPaths, findsFiles: this.fileFinder(file) });
    } else if (file.commonJsEntry || file.entryPaths) text = this.linkEntry(filePath, file);
    // A program's own ES modules import `process` themselves; `build` writes the CommonJS files.

    this.files.set(filePath, readsProcess ? `${text}\n${PROCESS_IMPORT}` : text);
    return file;
  }

  /** The file that `find` has for `specifier`, or the one that a package names in its place for a page. */
  private resolve(specifier: string, filePath: string, find: (specifier: string) => string | null): string | null {
    const { browserFiles } = this.resolver;
    return browserFiles ? browserFiles.resolve(specifier, filePath, find) : find(specifier);
  }

  private resolveRequire(specifier: string, filePath: string): string | null {
    return this.resolve(specifier, filePath, (from) => this.resolver.resolveRequire(from, filePath));
  }

  /** What an ES module imports of a `require`: what {@link joinNodeModules} adds keeps its name. */
  private specifierOfRequired(specifier: string, part: RequiredPart): string {
    const isAdded = !this.resolver.browserFiles && supplies(specifier, this.kind);
    return isAdded ? specifier : requiredSpecifier(specifier, part);
  }

  private linkImports(filePath: string, file: LoadedFile): void {
    for (const specifier of file.specifiers) {
      const target = this.linkImport(filePath, file, specifier);
      if (target !== undefined && this.visited.has(target)) file.loads.push({ target, leading: true });
    }
  }

  /** Whether the call that imports the file can have a module. Without one the call fails, and the program does not. */
  private canStart(filePath: string, importedAs: string): boolean {
    if (isPythonFile(filePath)) return true;
    const source = this.load(filePath, importedAs)?.source;
    return source !== undefined && !source.isDeclarationFile && syntaxErrors(source).length === 0;
  }

  /** The file that the specifier names, whose module the importer then has. */
  private linkImport(filePath: string, file: LoadedFile, specifier: string): string | undefined {
    // As with require, leave Node builtins for joinNodeModules before disk lookup can find a namesake.
    // A web project resolves its packages and browser replacements first.
    if (!this.resolver.browserFiles && this.getsOfNode(specifier)) return undefined;
    const { name, part } = writtenSpecifier(specifier);
    const target = this.resolve(name, filePath, (from) =>
      part ? this.resolver.resolveRequireInModule(from, filePath) : this.resolver.resolve(from, filePath, "esm-import"),
    );
    if (target === null) return undefined;
    if (this.isStartupComplete) {
      if (!this.canStart(target, name)) return undefined;
      const reached = this.visited.get(target);
      if (reached?.startsAsCommonJs && !reached.isCommonJs) this.isEntryImported = true;
    }
    const module = part === "whole" ? this.wholeTarget(target, name) : this.importTarget(target, name);
    if (module === undefined) return undefined;
    if (this.isStartupComplete || !file.startsAsCommonJs) this.imported.add(target);
    this.readMembers(filePath, file, specifier, target);
    file.imports.set(specifier, module);
    return target;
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
    const modules = this.requiredModules(uses, filePath);
    for (const [specifier, target] of modules) {
      linked.set(specifier, target === null ? specifier : createdRequireOf(specifier));
      if (target === null) continue;
      imports.set(createdRequireOf(specifier), this.requireTarget(target)!);
      loads.push({ target, leading: false });
    }
    return linked;
  }

  /** What the graph has of the modules a file requires: its file, or null for one that `joinNodeModules` adds. */
  private requiredModules(uses: RequireUses, filePath: string): ReadonlyMap<string, string | null> {
    const modules = new Map<string, string | null>();
    for (const specifier of requiredSpecifiers(uses)) {
      const target = this.resolveRequire(specifier, filePath);
      if (target !== null && this.load(target, specifier)) modules.set(specifier, target);
      else if (this.getsOfNode(specifier)) modules.set(specifier, null);
    }
    return modules;
  }

  private linkRequires(filePath: string, file: LoadedFile): void {
    const { source, imports, linked, loads } = file;
    const { requires, passesRequire, passedSpecifiers } = wrapperNames(source);
    const computed = this.guestPaths ? pathsRequired(source, path.dirname(filePath)) : [];
    const uses = { requires, passesRequire, passedSpecifiers: new Set([...passedSpecifiers, ...computed]) };
    const modules = this.requiredModules(uses, filePath);
    for (const [specifier, target] of modules) if (target === null) linked.set(specifier, specifier);
    const leading = leadingCode(source, (specifier) => modules.has(specifier));
    file.isTimeless = leading.isWholeFile;
    // The leading ones first: ES modules are evaluated in the order of their imports.
    for (const specifier of new Set([...leading.specifiers, ...modules.keys()])) {
      const target = modules.get(specifier);
      if (!target) continue;
      // An `import()` of the same file answers another module, its namespace.
      const loader = file.laterSpecifiers.has(specifier) ? createdRequireOf(specifier) : specifier;
      imports.set(loader, this.requireTarget(target)!);
      linked.set(specifier, loader);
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
    const input = this.read(filePath);
    if (input === undefined) return undefined;
    const previous = this.kind.previous?.get(filePath);
    if (previous?.text === input) {
      this.kind.current?.set(filePath, previous);
      let parsed: ts.SourceFile | undefined;
      return {
        ...previous,
        get source() {
          return (parsed ??= parseModule(filePath, input));
        },
        isCommonJs: false,
        startsAsCommonJs: false,
        writesWhole: false,
        entryPaths: this.pathsRead(filePath, input),
        commonJsEntry: false,
        createdRequire: undefined,
        loads: [],
        isTimeless: false,
        imports: new Map(),
        linked: new Map(),
      };
    }
    const parsed = parseModule(filePath, input);
    const running = withoutWrapperDeclarations(parsed);
    const undeclared = running === input ? parsed : parseModule(filePath, running);
    const commonJs = this.isCommonJs(filePath, undeclared);
    const source = commonJs ? undeclared : parsed;
    // A return exits the wrapper, preserving module.exports and skipping subsequent requires.
    const entry = commonJs && filePath === this.exportingEntry && hasNoWrapperReturn(source);
    const isCommonJs = commonJs && !entry;
    const commonJsEntry = entry && this.linkEntryRequires;
    const created = isCommonJs ? undefined : CreatedRequire.of(source);
    // The rewrite exports no names of a file that uses `module` as a value, as `require.main === module` does.
    const answered = entry ? withMainAnswered(source, this.mainModule(filePath, filePath)) : source.text;
    // Node has no other `require` in an ES module, but TypeScript and bundlers do.
    const rewritten =
      isCommonJs || created?.isOwn || source.isDeclarationFile
        ? source.text
        : rewriteCjsRequire(answered, {
            linkMembers: commonJsEntry,
            specifierOf: (specifier, part) => this.specifierOfRequired(specifier, part),
          });
    // TypeScript takes every `.cjs` file for a module, and the rewrite makes one.
    const isModule = entry && (rewritten !== source.text || filePath.endsWith(".cjs"));
    const text = isModule
      ? rewritten.replace(/^(?:#!.*\r?\n)?/, (shebang) => shebang + strictnessOf(source))
      : rewritten;
    const written = text === source.text ? source : parseModule(filePath, text);
    const createdRequire = created && written !== source ? CreatedRequire.of(written) : created;
    const laterSpecifiers = laterSpecifiersOf(written);
    const specifiers = isCommonJs ? new Set<string>() : importedSpecifiers(written);
    const readsProcess = !isCommonJs && !!packageOfFile(filePath) && wrapperNames(written).readsProcess;
    // The syntax itself must establish an ES module even after the package type changes.
    if (
      this.kind.current &&
      !commonJs &&
      !createdRequire &&
      written === source &&
      ts.isExternalModule(source) &&
      !/\.(cjs|json)$/.test(filePath)
    )
      this.kind.current.set(filePath, { text, specifiers, laterSpecifiers, readsProcess });
    return {
      text,
      specifiers,
      laterSpecifiers,
      readsProcess,
      source: written,
      isCommonJs,
      startsAsCommonJs: commonJs,
      writesWhole: written !== source && exportedNames(written).has("default") && !exportedNames(source).has("default"),
      entryPaths: this.pathsRead(filePath, text, entry || createdRequire !== undefined),
      commonJsEntry: commonJsEntry && text.includes("require") && wrapperNames(written).requires.length > 0,
      createdRequire,
      loads: [],
      isTimeless: false,
      imports: new Map(),
      linked: new Map(),
    };
  }

  /** What `__filename` and the like are in an ES module of the graph that Node or TypeScript runs as CommonJS, or that creates a `require`. */
  private pathsRead(filePath: string, text: string, isCommonJs = false): CommonJsLinks["paths"] {
    return isCommonJs || this.compilesToCommonJs(filePath) ? this.guestPaths?.(filePath, text) : undefined;
  }

  private read(filePath: string): string | undefined {
    const text = isLeftOut(filePath) ? "" : readText(filePath);
    if (text === undefined || isPythonFile(filePath)) return undefined;
    if (isJson(filePath)) return jsonLoader(text);
    return this.resolver.foldEnvironment(text, this.otherNames);
  }

  /**
   * As Node tells them apart. A TypeScript file with `import` or `export` is an ES module here, whatever its name, and one
   * that uses no CommonJS stays a script, whose types the whole program has.
   */
  private isCommonJs(filePath: string, source: ts.SourceFile): boolean {
    if (/\.m[jt]s$/.test(filePath)) return false;
    if (/\.(cjs|json)$/.test(filePath)) return true;
    if (ts.isExternalModule(source) || this.resolver.packageType(filePath) === "module") return false;
    return !/\.[cm]?tsx?$/.test(filePath) || needsWrapper(source);
  }

  /** TypeScript compiles a file of a package that is not `"type": "module"` to CommonJS. */
  private compilesToCommonJs(filePath: string): boolean {
    return /\.tsx?$/.test(filePath) && this.resolver.packageType(filePath) !== "module";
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
  const graphWith = (otherNames: OtherNames) => {
    kind.current?.clear();
    return new CjsLoaderGraph(resolver, exportsEntry ? entry : undefined, kind, rootDir, otherNames).build(entry);
  };
  let built = graphWith(hasSystem ? "unknown" : "absent");
  // Only the whole graph tells, and few programs do.
  if (hasProcess && !hasSystem && [...built.modules.files.values()].some(mayChangeEnvironment))
    built = graphWith("unknown");
  const { modules, entryModule } = built;
  const graph = keyedProjectGraph(modules.files, rootDir, modules);
  if (entryModule !== undefined) graph.fileKeys.set(entry, graph.fileKeys.get(entryModule)!);
  return {
    ...graph,
    packageData: modules.packageData,
    dependencyFilenames: modules.dependencies?.names.size ? modules.dependencies.names : undefined,
  };
}
