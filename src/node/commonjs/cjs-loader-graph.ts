// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8815) The module graph of an entry file with Node's CommonJS semantics: every CommonJS and JSON file is an ES
// module that loads it on demand (`src/node/commonjs/cjs-module-loader.ts`). `resolveAllImports` rewrites `require` to an `import`
// instead; the ordinary pipeline keeps that.
//
// Every module is in the graph, also one that only a call may load. Where ES module evaluation gives Node's load order
// anyway, a file is evaluated as a module (`cjs-load-order.ts`). An ES module that CommonJS requires is evaluated
// with its importers, before the `require` runs: ES modules have no lazy evaluation.

import * as path from "path";
import { modulePaths } from "./cjs-lookup-paths.js";
import { ModuleConsumers } from "./cjs-loader-bindings.js";
import { evalScriptText, needsEvalBindings } from "../../resolve/eval-script.js";
import { rejectedEntry } from "../contracts/eval-command.js";
import { requireFactory, requireProperties, factorySource, type RequireFactory } from "./cjs-require-factory.js";
import { mayChangeEnvironment, type OtherNames } from "./cjs-standalone-env-fold.js";
import { cjsExportNames } from "./cjs-export-names.js";
import { ForwardedRequests, type ImportChoices } from "../resolve/node-import-arguments.js";
import { NodeDynamicImports, type LinkFailures } from "../resolve/node-dynamic-imports.js";
import { guestImportEdits } from "../resolve/guest-imports.js";
import { ComputedRequests, computedCalls } from "./cjs-computed-require.js";
import { cacheSource, CACHE_SPECIFIER, ModuleCache } from "./cjs-module-cache.js";
import { CreatedRequire } from "./cjs-created-require.js";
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
  linkedUses,
  cachedModuleMember,
  requireFunction,
  requiredSpecifiers,
  withMainAnswered,
  wrapperEdits,
} from "./cjs-module-loader.js";
import { rewriteCjsRequire } from "./cjs-rewrite.js";
import { mayExportRequire, memberName, searchAccess, wrapperNames } from "./cjs-wrapper-names.js";
import { isPythonFile } from "../../compiler/python-files.js";
import { pythonSpecifiers } from "../../compiler/python-imports.js";
import { getDefaultEnvironment } from "../../env.js";
import type { ModuleResolver } from "../../resolve.js";
import { importedCommonJsName } from "../../shared/contracts/typed-module.js";
import { ts } from "../../ts-api.js";
import { type ProgramKind as CommandKind, diagnosticsChannel, supplies } from "./cjs-command.js";
import { DependencyFilenames } from "../../resolve/dependency-filenames.js";
import { leadingCode } from "./cjs-leading-code.js";
import { isLeftOut } from "../../resolve/browser-files.js";
import { hasNoWrapperReturn, type LoadedModule, modulesLoadedInOrder } from "./cjs-load-order.js";
import { type KeyedProjectGraph, keyedProjectGraph, projectGuestPaths } from "../../resolve/keyed-project-graph.js";
import { directExportNames, importSpecifier, packageOfFile, parseModule } from "../../resolve/module-specifiers.js";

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

interface ModuleImports {
  readonly text: string;
  readonly specifiers: ReadonlySet<string>;
  readonly readsProcess: boolean;
}
export type PreviousImports = Map<string, ModuleImports>;
interface LoadedFile extends LoadedModule, ModuleImports {
  /** The `require` an ES module creates. */
  readonly createdRequire: CreatedRequire | undefined;
  readonly factory?: RequireFactory;
  /** Keep original require bindings when a command entry is rewritten as ES imports. */
  readonly bindingSource?: ts.SourceFile;
  factoryText?: string;
  /** Node runs this file as CommonJS, also where it is an ES module here. */
  readonly startsAsCommonJs: boolean;
  /** This file exports as an ES module but still has its own CommonJS require. */
  readonly commonJsEntry: boolean;
  /** A CommonJS entry may read its guest filename even without any static require calls. */
  readonly entryPaths: CommonJsLinks["paths"];
  /** What an ES module requires, for which it has imports that resolve as a `require` does. */
  readonly requires: ReadonlySet<string>;
  readonly loads: { target: string; leading: boolean; specifier?: string }[];
  isTimeless: boolean;
  /** Specifier to module, as `projectResolutions` holds it. */
  readonly imports: Map<string, string>;
  /** What the file requires and the graph has. */
  readonly linked: Set<string>;
}

interface ProgramKind extends CommandKind {
  readonly importChoices?: ImportChoices;
  readonly linkFailures?: LinkFailures;
  readonly guestLoader?: ReturnType<typeof import("../resolve/guest-commonjs.js").guestCommonJs>;
  readonly traceRequests?: boolean;
  readonly builtinAttributes?: boolean;
  readonly evalEntry?: { file: string; text: string };
  readonly previous?: PreviousImports;
  readonly current?: PreviousImports;
}

class CjsLoaderGraph {
  readonly dependencies?: DependencyFilenames;
  private dynamicGuest = false;
  private readonly dynamicImports?: NodeDynamicImports;
  private readonly forwarded?: ForwardedRequests;
  private readonly dataImports = new Set<string>();
  private readonly guestPaths?: ReturnType<typeof projectGuestPaths>;
  /** Every module, those made for a file included, after what it imports. */
  readonly files = new Map<string, string>();
  private readonly imports = new Map<string, ReadonlyMap<string, string>>();
  private readonly loaded = new Map<string, LoadedFile | undefined>();
  private readonly visited = new Map<string, LoadedFile>();
  /** The files whose imports are being visited: a `require` of one closes a cycle. */
  private readonly open = new Set<string>();
  private relinkEntry = false;
  private observesCache = false;
  private traceRequested = false;
  private validateAddress = false;
  private computed?: ComputedRequests;
  private evalRequests?: Set<string>;

  constructor(
    private readonly resolver: ModuleResolver,
    /** The entry of a program whose exports are its own, also if it is CommonJS. */
    private readonly exportingEntry: string | undefined,
    private readonly kind: ProgramKind,
    private readonly rootDir: string,
    /** What is known of the environment. */
    private readonly otherNames: OtherNames,
    private readonly linkEntryRequires = true,
    private readonly cacheFile?: string,
  ) {
    if (!resolver.browserFiles && (kind.hasSystem || kind.privateFs)) {
      if (kind.privateFs && kind.hasProcess) this.dependencies = new DependencyFilenames();
      this.guestPaths = projectGuestPaths(rootDir, resolver, this.dependencies, kind.hasSystem);
      if (kind.hasSystem && kind.hasProcess && !kind.guestLoader) {
        this.forwarded = new ForwardedRequests(kind.importChoices);
        this.dynamicImports = new NodeDynamicImports(
          () => this.canonicalize(rootDir),
          this.guestPaths,
          () => this.linker().context,
          (id, file) => (this.supplied(id) ? undefined : resolver.dynamicPackage(id, file)),
          {
            supplied: (id) => this.supplied(id),
            trace: kind.traceRequests,
            attributes: kind.builtinAttributes,
            evalFile: kind.evalEntry?.file,
            failures: kind.linkFailures,
          },
        );
      }
    }
  }

  readonly canonicalize = (filePath: string): string => this.resolver.canonicalize(filePath);
  readonly getResolvedImports = (filePath: string): ReadonlyMap<string, string> =>
    this.imports.get(filePath) ?? new Map();

  /**
   * An ES dependency, even a transitive one, evaluates before the entry body.
   * Mixing it with deferred CommonJS reads can reverse their order. Link
   * commands with the ordinary loader and library exports with static imports.
   */
  build(entry: string): { modules: CjsLoaderGraph; entryModule: string | undefined } {
    const hadErrors = !!this.resolver.packageErrors?.length;
    if (this.cacheFile) this.files.set(this.cacheFile, "");
    else if (this.kind.guestLoader) this.observesCache = true;
    const entryModule = this.importTarget(entry);
    // An exported factory also serves calls in its importers. Collect those edges before emitting it.
    let consumers: ModuleConsumers | undefined;
    let withPaths = false;
    if (this.cacheFile)
      for (const [path, file] of this.visited) {
        // A caller can read a cached child's paths before its body returns.
        withPaths ||= /\bpaths\b|\\u/.test(file.text);
        if (file.factory?.exports.size) {
          if (!consumers || consumers.size !== this.visited.size) consumers = new ModuleConsumers(this.visited);
          consumers.collect(path, file.factory.exports, file.factory.collect);
          file.factoryText = this.linkFactory(file, file.factory);
          if (!file.isCommonJs) this.files.set(path, file.factoryText + this.files.get(path)!);
        }
      }
    const importChoices = this.forwarded?.collect(() =>
      consumers?.size === this.visited.size ? consumers : new ModuleConsumers(this.visited),
    );
    const linkFailures = this.dynamicImports?.linkFailures(this.visited);
    const builtinAttributes = this.kind.builtinAttributes || this.dynamicImports?.hasBuiltinOptions;
    const relink =
      importChoices || linkFailures || this.relinkEntry || (builtinAttributes && !this.kind.builtinAttributes);
    if (!relink && !this.observesCache && this.visited.has(entry)) this.emitCommonJs(entry, withPaths);
    // Options such as { paths } can expose the first map failure during
    // wrapper emission. Reuse the memoized answers to link all wrappers consistently.
    const lateFailure = this.cacheFile && !hadErrors && this.resolver.packageErrors?.length;
    const startup = this.resolver.packageImports?.startup(entry, this.visited);
    if (startup?.error) {
      // The ES linker rejects the graph before executing any module body.
      this.files.clear();
      this.imports.clear();
      this.files.set(entry, `import process from "node:process";\n` + rejectedEntry(startup.error));
      return { modules: this, entryModule: entry };
    }
    const warning = startup ? (startup.quiet ? "quiet" : "warn") : undefined;
    // A mapped require must remain lazy even if the program never reads require.cache.
    if (!this.cacheFile && (this.resolver.packageRequests?.size || warning === "warn")) this.observesCache = true;
    // A listener in any dependency can observe earlier callers after it subscribes.
    const traceRequests = this.kind.traceRequests || this.traceRequested || this.kind.guestLoader?.traceRequests;
    const startTracing = traceRequests && !this.kind.traceRequests;
    if (relink || this.observesCache || lateFailure || startTracing) {
      // A cache observer needs a loader for the entry too. Hoisted imports cannot see cache changes before a require.
      let cache = this.cacheFile;
      if (this.observesCache || (startTracing && !cache)) {
        cache = entry + ".__cache.js";
        while (this.files.has(cache)) cache += ".js";
      }
      const { resolver, kind, rootDir, otherNames } = this;
      // A command requiring ESM needs the same namespace as a nested CommonJS
      // caller. The static export rewrite would turn it into a default import.
      const exportingEntry = cache || kind.hasSystem ? undefined : entry;
      return new CjsLoaderGraph(
        resolver,
        exportingEntry,
        {
          ...kind,
          traceRequests,
          builtinAttributes,
          importChoices: importChoices ?? kind.importChoices,
          linkFailures: linkFailures ?? kind.linkFailures,
        },
        rootDir,
        otherNames,
        false,
        cache,
      ).build(entry);
    }
    if (this.cacheFile) {
      if (warning === "warn") {
        this.visited.get(entry)!.imports.set(CACHE_SPECIFIER, this.cacheFile);
        this.files.set(entry, `import "${CACHE_SPECIFIER}";\n` + this.files.get(entry)!);
      }
      this.files.set(
        this.cacheFile,
        cacheSource({
          errors: this.resolver.packageErrors,
          validateAddress: this.validateAddress,
          requests: this.resolver.packageRequests,
          startup: warning,
          trace: this.kind.traceRequests,
          guest: !!this.kind.guestLoader,
        }) + (this.kind.guestLoader?.(this.dynamicGuest, this.dataImports) ?? ""),
      );
      this.computed?.finish(this.files, this.cacheFile);
    }
    this.dynamicImports?.finish(entry, this.files, this.visited);
    return { modules: this, entryModule };
  }

  /** A proven miss needs the calling record even without an explicit read of require.cache. */
  private observeMiss(file: string, specifier: string): void {
    if (
      !this.observesCache &&
      this.kind.hasSystem &&
      !this.cacheFile &&
      this.guestPaths?.(file)?.resolve(specifier) === null
    )
      this.observesCache = true;
  }

  private paths(file: string, text?: string): CommonJsLinks["paths"] {
    const paths = this.guestPaths?.(file, text);
    if (!paths?.command) return paths;
    if (file === this.kind.evalEntry?.file && file.endsWith(".cjs")) paths.filename = "[eval]";
    if (this.cacheFile) return { ...paths, searchEdit: (access, cache) => this.linker().searchEdit(access, cache) };
    return {
      ...paths,
      resolve: (id) => {
        const target = paths.resolve(id);
        if (target === null) this.observesCache = true;
        return target;
      },
    };
  }

  private cache(file: string, source?: ts.SourceFile, main = false, withPaths = false): ModuleCache | undefined {
    if (!this.cacheFile) return;
    const paths = this.guestPaths?.(file);
    if (paths)
      return new ModuleCache(source ? freshName(source, "__cjs_cache") : "__cjs_cache", paths.filename, {
        entry: main && this.kind.evalEntry ? "eval" : main,
        mapped: this.resolver.packageErrors?.length ? (main ? "entry" : "module") : undefined,
        guest: !!this.kind.guestLoader,
        requests: this.resolver.packageRequests,
        paths: withPaths ? modulePaths(path.posix.dirname(paths.filename)) : undefined,
        trace: this.kind.traceRequests,
      });
  }

  private emitCommonJs(entry: string, withPaths: boolean): void {
    const inOrder = this.cacheFile ? new Set<string>() : modulesLoadedInOrder(entry, this.visited);
    const first = this.visited.get(entry)!;
    const emit = (filePath: string, paths: CommonJsLinks["paths"]) => {
      const { source, imports, linked, loads, factoryText, factory } = this.visited.get(filePath)!;
      // Only a sole eager CommonJS file (possibly imported by an ES entry)
      // can inspect an inherited property before another user file runs.
      const freshModule =
        inOrder.has(filePath) &&
        this.visited.size === (filePath === entry ? 1 : 2) &&
        (filePath === entry || (!first.isCommonJs && first.loads[0]?.target === filePath)) &&
        loads.length === 0;
      const cache = this.cache(filePath, source, filePath === entry, withPaths);
      const guest = this.kind.guestLoader;
      const dynamic =
        cache && guest
          ? guestImportEdits(
              source,
              cache.importer(),
              (id, literal) => {
                // Share the guest URL cache even when a project file also
                // requires this builtin. require does not create an ES job.
                if (this.supplied(id)) return !guest.registerBuiltin(id);
                return literal && (imports.has(id) || this.resolver.hasImportTarget(id, filePath));
              },
              this.dataImports,
            )
          : [];
      if (dynamic.length) this.dynamicGuest = true;
      const base = factory?.wrapper;
      const owner = base && this.guestPaths?.(filePath);
      const stop = base && this.linker().guard(source);
      const links = {
        forwarded:
          factory && base && owner && cache && stop
            ? { loads: base.loads, properties: requireProperties(base, factory.cwd, stop, owner, cache), stop }
            : undefined,
        dynamic,
        linked,
        main: first.startsAsCommonJs ? this.mainModule(entry, filePath) : undefined,
        freshModule,
        soleCommand: filePath === entry && this.visited.size === 1 && !cache?.guest && !this.kind.evalEntry,
        evalScript: filePath === this.kind.evalEntry?.file ? this.evalRequests : undefined,
        cache,
        paths,
      };
      const text = inOrder.has(filePath)
        ? evaluatedCommonJs(source, links)
        : loadedCommonJs(source, links, imports.has(CYCLE) ? CYCLE : undefined);
      this.files.set(filePath, (factoryText ?? "") + text);
    };
    // Local wrappers reserve their require.resolve answers before dependencies get names.
    // Replacing an existing entry in files keeps the original module order.
    const later = new Set<string>();
    for (const [filePath, file] of this.visited) {
      if (!file.isCommonJs || isJson(filePath)) continue;
      const paths = this.paths(filePath, file.text);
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

  /** The paths a file reads once the dependencies have names: only a file of the program has one (#10792). */
  private dependentPaths(filePath: string, names: ReadonlyMap<string, string>): CommonJsLinks["paths"] {
    const local = this.paths(filePath);
    const filename = local?.filename ?? names.get(filePath);
    if (filename === undefined) return undefined;
    const resolve = (specifier: string) =>
      local?.resolve(specifier) ?? names.get(this.resolver.resolveRequire(specifier, filePath) ?? "");
    return { ...local, filename, command: local?.command ?? false, resolve };
  }

  /**
   * What `require.main` is in the file, where `entry` is CommonJS. A command runs its entry; the exports of any other
   * program are for its host, which loads the entry as a library.
   */
  private mainModule(entry: string, filePath: string): MainModule | undefined {
    if (this.kind.evalEntry || (this.exportingEntry !== undefined && !this.kind.hasSystem)) return undefined;
    return { isThisFile: filePath === entry, filename: this.guestPaths?.(entry)?.filename };
  }

  /** The module that `import … from` the file reaches. */
  private importTarget(filePath: string, importedAs?: string): string | undefined {
    if (isPythonFile(filePath)) return this.addPython(filePath);
    // The command's own wrapper has no namespace consumer.
    const nodeNamespace = this.kind.hasSystem && this.kind.hasProcess && this.visited.size > 0 && !isJson(filePath);
    const file = this.visit(filePath, importedAs);
    if (!file?.isCommonJs) return file && filePath;
    return this.addModule(importedCommonJsName(filePath), filePath, () =>
      commonJsFacade(MADE_FOR, this.exportNames(filePath), nodeNamespace),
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
    this.files.set(module, cycleLoader(this.cacheFile ? "parent" : ""));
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
    const entry = this.exportingEntry && this.visited.get(this.exportingEntry);
    if (!file.isCommonJs && entry && (entry.commonJsEntry || (this.kind.hasSystem && entry.startsAsCommonJs))) {
      this.relinkEntry = true;
      return file;
    }
    this.visited.set(filePath, file);
    this.open.add(filePath);
    if (file.factory && !file.factory.exports.size && this.cacheFile)
      file.factoryText = this.linkFactory(file, file.factory);
    if (file.isCommonJs) this.linkRequires(filePath, file);
    else this.linkImports(filePath, file);
    this.dynamicImports?.link(filePath, (target) => this.importTarget(target));
    this.open.delete(filePath);
    this.imports.set(filePath, file.imports);
    const { createdRequire, readsProcess } = file;
    let text = file.text;
    if (this.cacheFile && (file.isCommonJs || createdRequire || file.factory))
      file.imports.set(CACHE_SPECIFIER, this.cacheFile);
    if (createdRequire)
      text = createdRequire.link(
        this.linkLoaders(createdRequire, filePath, file),
        this.kind.hasSystem ? this.paths(filePath) : undefined,
        this.cache(filePath, file.source),
      );
    else if (!file.isCommonJs && file.factoryText) text = file.factoryText + text;
    else if (file.commonJsEntry || file.entryPaths) text = this.linkEntry(filePath, file);
    // A program's own ES modules import `process` themselves; `build` writes the CommonJS files.
    this.files.set(filePath, readsProcess ? `${text}\n${PROCESS_IMPORT}` : text);
    return file;
  }

  /** The file that `find` has for `specifier`, or the one that a package names in its place for a page. */
  private resolve(specifier: string, filePath: string, find: (specifier: string) => string | null): string | null {
    const { browserFiles } = this.resolver;
    return browserFiles ? browserFiles.resolve(specifier, filePath, find) : find(specifier);
  }

  private supplied(id: string): boolean {
    if (!supplies(id, this.kind)) return false;
    if (this.kind.hasSystem && this.kind.hasProcess && diagnosticsChannel(id)) this.traceRequested = true;
    return true;
  }

  private resolveRequire(specifier: string, filePath: string): string | null {
    if (this.kind.hasSystem && this.guestPaths && specifier.startsWith("/")) {
      const owner = this.guestPaths(filePath);
      const relative = owner?.request(specifier);
      return relative && owner?.resolve(relative) ? this.resolver.resolveRequire(relative, filePath) : null;
    }
    return this.resolve(specifier, filePath, (from) => this.resolver.resolveRequire(from, filePath));
  }

  private linkImports(filePath: string, file: LoadedFile): void {
    const { specifiers, imports, loads, requires, startsAsCommonJs } = file;
    for (const specifier of specifiers) {
      // As with require, leave Node builtins for joinNodeModules before disk lookup can find a namesake.
      // A web project resolves its packages and browser replacements first.
      if (!this.resolver.browserFiles && this.supplied(specifier)) continue;
      const target = this.resolve(specifier, filePath, (from) =>
        !requires.has(specifier)
          ? this.resolver.resolve(from, filePath, "esm-import")
          : startsAsCommonJs && this.kind.hasSystem && (isJson(from) || from.startsWith("/"))
            ? this.resolveRequire(from, filePath)
            : this.resolver.resolveRequireInModule(from, filePath),
      );
      const module = target === null ? undefined : this.importTarget(target, specifier);
      if (target === null || module === undefined) {
        if (startsAsCommonJs && requires.has(specifier)) this.observeMiss(filePath, specifier);
        if (target === null && !startsAsCommonJs && !requires.has(specifier))
          this.dynamicImports?.missing(file.source, specifier);
        continue;
      }
      imports.set(specifier, module);
      if (this.visited.has(target)) loads.push({ target, specifier, leading: true });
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

  private syntheticParent(filename: string) {
    const root = this.canonicalize(this.rootDir);
    const parent = path.join(root, filename);
    if (!this.guestPaths?.(parent)) return;
    // The parent may be virtual. Refuse to rebase through any symlink.
    for (let dir = path.dirname(parent); dir !== root; dir = path.dirname(dir))
      if (this.canonicalize(dir) !== dir || path.dirname(dir) === dir) return;
    return parent;
  }

  private linkFactory(file: LoadedFile, factory: RequireFactory) {
    this.validateAddress ||= factory.validateAddress;
    const stop = this.linker().guard(file.source);
    if (factory.wrapper) {
      const { parent, loads } = factory.wrapper;
      const missing = new Set([...loads].filter((id) => !file.linked.has(id)));
      const modules = this.requiredModules({ requires: [], passesRequire: true, passedSpecifiers: missing }, parent);
      this.open.add(parent);
      for (const [id, target] of modules) this.addRequire(file, id, target, false);
      this.open.delete(parent);
      if (!factory.creates) return "";
    }
    return factorySource(factory, stop, (parent, uses, prefix) => {
      const paths = this.guestPaths?.(parent);
      if (!paths) return;
      const linked = this.linkLoaders(uses, parent, file, prefix);
      return {
        linked,
        resolve: paths.resolve,
        search: paths.search,
        errors: this.resolver.packageErrors,
        requests: this.resolver.packageRequests,
        trace: this.kind.traceRequests,
      };
    });
  }

  /** Modules whose loaders an ES module imports to call as a require. */
  private linkLoaders(uses: RequireUses, filePath: string, file: LoadedFile, prefix = ""): Map<string, string> {
    const { imports, loads } = file;
    const linked = new Map<string, string>();
    const modules = this.requiredModules(uses, filePath);
    for (const [specifier, target] of modules) {
      const loader = createdRequireOf(prefix ? prefix + ":" + specifier : specifier);
      linked.set(specifier, target === null ? specifier : loader);
      if (target === null) continue;
      imports.set(loader, this.requireTarget(target)!);
      loads.push({ target, leading: false, specifier: file.commonJsEntry && !prefix ? specifier : undefined });
    }
    return linked;
  }

  /** What the graph has of the modules a file requires: its file, or null for one that `joinNodeModules` adds. */
  private requiredModules(uses: RequireUses, filePath: string): ReadonlyMap<string, string | null> {
    const modules = new Map<string, string | null>();
    for (const specifier of requiredSpecifiers(uses)) {
      const target = this.resolveRequire(specifier, filePath);
      if (target !== null && this.load(target, specifier)) modules.set(specifier, target);
      else if (this.supplied(specifier)) modules.set(specifier, null);
      else this.observeMiss(filePath, specifier);
    }
    return modules;
  }

  private linkRequires(filePath: string, file: LoadedFile): void {
    const { source, linked } = file;
    const requests = filePath === this.kind.evalEntry?.file ? this.evalRequests : undefined;
    const modules = this.requiredModules(linkedUses(wrapperNames(source), requests), filePath);
    for (const [specifier, target] of modules) if (target === null) linked.add(specifier);
    const leading = leadingCode(source, (specifier) => modules.has(specifier));
    file.isTimeless = leading.isWholeFile;
    // The leading ones first: ES modules are evaluated in the order of their imports.
    for (const specifier of new Set([...leading.specifiers, ...modules.keys()])) {
      const target = modules.get(specifier);
      if (!target) continue;
      this.addRequire(file, specifier, target, leading.specifiers.has(specifier));
    }
  }

  private addRequire(file: LoadedFile, specifier: string, target: string | null, leading: boolean) {
    file.linked.add(specifier);
    if (target === null) return;
    file.imports.set(specifier, this.requireTarget(target)!);
    file.loads.push({ target, specifier, leading });
  }

  /** Only a linked import or require supplies a name. The re-export lexer can also visit shadowed calls. */
  private load(filePath: string, linkedAs?: string): LoadedFile | undefined {
    if (!this.loaded.has(filePath)) this.loaded.set(filePath, this.loadNew(filePath));
    const file = this.loaded.get(filePath);
    if (file && linkedAs) this.dependencies?.resolved(linkedAs, filePath);
    return file;
  }

  private readonly builders = new Map<string, ts.SourceFile | undefined>();
  private readonly helperTargets = new Map<string, string>();
  private readonly jsonTables = new Map<string, string>();

  /** Both JavaScript helpers and data tables must resolve within the guest. */
  private helperTarget(file: string, id: string) {
    const key = file + "\0" + id;
    const known = this.helperTargets.get(key);
    if (known) return known;
    const owner = this.guestPaths?.(file);
    const request = owner?.request(id);
    if (!request || !owner?.resolve(request)) return;
    const target = this.resolveRequire(request, file);
    if (!target || !this.guestPaths?.(target)) return;
    this.helperTargets.set(key, target);
    return target;
  }

  /** Read candidate helpers without executing them or recursing into load(). */
  private builder(file: string, id: string): ts.SourceFile | undefined {
    const target = this.helperTarget(file, id);
    if (!target || !/\.c?js$/.test(target)) return;
    if (!this.builders.has(target)) {
      const input = this.read(target);
      const source = input === undefined ? undefined : parseModule(target, input);
      this.builders.set(target, source && this.isCommonJs(target, source) ? source : undefined);
    }
    return this.builders.get(target);
  }

  private linker() {
    return (this.computed ??= new ComputedRequests(
      this.guestPaths!,
      {
        forwarded: this.forwarded,
        source: (file, id) => this.builder(file, id),
        readJson: (file, id) => {
          const target = this.helperTarget(file, id);
          if (!target || !isJson(target)) return;
          const previous = this.jsonTables.get(target);
          if (previous !== undefined) return previous;
          const text = readText(target);
          if (text !== undefined) this.jsonTables.set(target, text);
          return text;
        },
      },
      (id) => this.supplied(id),
      this.kind.evalEntry?.file.endsWith(".mjs") ? this.kind.evalEntry.file : undefined,
    ));
  }

  private loadNew(filePath: string): LoadedFile | undefined {
    const input = this.read(filePath);
    if (input === undefined) return undefined;
    const previous = this.kind.previous?.get(filePath);
    if (previous?.text === input && !this.kind.evalEntry && !this.dynamicImports?.needsScan(input)) {
      this.kind.current?.set(filePath, previous);
      let parsed: ts.SourceFile | undefined;
      return {
        ...previous,
        get source() {
          return (parsed ??= parseModule(filePath, input));
        },
        isCommonJs: false,
        startsAsCommonJs: false,
        entryPaths: undefined,
        commonJsEntry: false,
        createdRequire: undefined,
        requires: new Set(),
        loads: [],
        isTimeless: false,
        imports: new Map(),
        linked: new Set(),
      };
    }
    let source = this.prepare(filePath, input);
    const commonJs = this.isCommonJs(filePath, source);
    let factory: RequireFactory | undefined;
    let createdRequire = commonJs ? undefined : CreatedRequire.of(source);
    if (
      (!createdRequire ||
        createdRequire.escapes ||
        createdRequire.unsupported.some(
          (use) =>
            use.what === "createRequire" || (use.what === "require.resolve" && !use.isCallee && !searchAccess(use)),
        )) &&
      this.kind.hasSystem &&
      this.kind.hasProcess &&
      this.guestPaths &&
      (source.text.includes("createRequire") || (commonJs && mayExportRequire(source)))
    ) {
      const evaluation = this.kind.evalEntry;
      const cwd = evaluation ? path.posix.dirname(this.guestPaths(evaluation.file)!.filename) : "/";
      factory = requireFactory(
        source,
        { ...this.linker().context, cwd },
        commonJs,
        this.cacheFile ? (name) => this.syntheticParent(name) : undefined,
      );
      if (factory) {
        if (!this.cacheFile) this.observesCache = true;
        source = factory.source;
        createdRequire = undefined;
      }
    }
    // A return exits the wrapper, preserving module.exports and skipping subsequent requires.
    const entry =
      commonJs &&
      filePath === this.exportingEntry &&
      (filePath !== this.kind.evalEntry?.file || !needsEvalBindings(source)) &&
      hasNoWrapperReturn(source);
    const isCommonJs = commonJs && !entry;
    const commonJsEntry = entry && this.linkEntryRequires;
    if (entry && !factory) createdRequire = CreatedRequire.of(source);
    if (this.kind.hasSystem && this.guestPaths && (createdRequire || (commonJs && /require|\\u/.test(source.text)))) {
      const names = commonJs ? wrapperNames(source) : createdRequire;
      if (!this.cacheFile && names?.unsupported.some(searchAccess)) this.observesCache = true;
      const calls = names && computedCalls(names);
      if (calls?.length) {
        const linked = this.linker().rewrite(source, calls);
        if (linked !== source) {
          if (!this.cacheFile) this.observesCache = true;
          else {
            source = linked;
            if (createdRequire) createdRequire = CreatedRequire.of(source);
          }
        }
      }
    }
    if (
      this.kind.hasSystem &&
      this.guestPaths &&
      !this.cacheFile &&
      !this.observesCache &&
      /cache|parent|children|module|\\u/.test(source.text)
    ) {
      const names = commonJs ? wrapperNames(source) : createdRequire;
      this.observesCache =
        !!names &&
        (names.unsupported.some(({ what }) => what === "require.cache" || cachedModuleMember(what)) ||
          ("mainReads" in names &&
            names.mainReads.some((read) => ["parent", "children"].includes(memberName(read.parent) ?? ""))));
    }
    // The rewrite exports no names of a file that uses `module` as a value, as `require.main === module` does.
    const answered = entry ? withMainAnswered(source, this.mainModule(filePath, filePath)) : source.text;
    // Node has no other `require` in an ES module, but TypeScript and bundlers do.
    const text =
      isCommonJs || createdRequire || factory
        ? source.text
        : rewriteCjsRequire(answered, { linkMembers: commonJsEntry });
    const written = text === source.text ? source : parseModule(filePath, text);
    const specifiers = isCommonJs ? new Set<string>() : importedSpecifiers(written);
    const readsProcess =
      !isCommonJs &&
      (this.kind.evalEntry?.file === filePath || !!packageOfFile(filePath)) &&
      wrapperNames(written).readsProcess;
    // The syntax itself must establish an ES module even after the package type changes.
    if (
      this.kind.current &&
      !commonJs &&
      !createdRequire &&
      !factory &&
      !this.kind.evalEntry &&
      text === input &&
      !this.dynamicImports?.needsScan(input) &&
      written === source &&
      ts.isExternalModule(source) &&
      !/\.(cjs|json)$/.test(filePath)
    )
      this.kind.current.set(filePath, { text, specifiers, readsProcess });
    return {
      text,
      specifiers,
      readsProcess,
      source: written,
      bindingSource: commonJs && written !== source ? source : undefined,
      isCommonJs,
      startsAsCommonJs: commonJs,
      entryPaths: entry ? this.paths(filePath, text) : undefined,
      commonJsEntry: commonJsEntry && text.includes("require") && wrapperNames(written).requires.length > 0,
      createdRequire,
      factory,
      requires: rewrittenRequires(source, written),
      loads: [],
      isTimeless: false,
      imports: new Map(),
      linked: new Set(),
    };
  }

  private read(filePath: string): string | undefined {
    const entry = this.kind.evalEntry;
    const text =
      entry?.file === filePath
        ? entry.text
        : isLeftOut(filePath)
          ? ""
          : (this.jsonTables.get(filePath) ?? readText(filePath));
    if (text === undefined || isPythonFile(filePath)) return undefined;
    if (isJson(filePath)) return jsonLoader(text, this.cache(filePath), this.guestPaths?.(filePath)?.filename);
    return this.resolver.foldEnvironment(text, this.otherNames);
  }

  private prepare(filePath: string, input: string) {
    const parsed = parseModule(filePath, input);
    const entry = this.kind.evalEntry;
    const source = this.dynamicImports?.prepare(parsed) ?? parsed;
    if (entry?.file !== filePath || !filePath.endsWith(".cjs")) return source;
    this.evalRequests = new Set();
    const script = evalScriptText(source, this.evalRequests);
    return script === source.text ? source : parseModule(filePath, script);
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
  return modules.dependencies?.names.size ? { ...graph, dependencyFilenames: modules.dependencies.names } : graph;
}
