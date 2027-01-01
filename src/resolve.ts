// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import * as path from "path";
import { ts } from "./ts-api.js";
import type { CompileOptions } from "./index.js";
import { rewriteCjsRequire } from "./node/commonjs/cjs-rewrite.js";
import {
  foldStandaloneProcessEnv,
  foldStandaloneProcessEnvBranches,
  type OtherNames,
} from "./node/commonjs/cjs-standalone-env-fold.js";
import { hoistStandaloneNestedRequires } from "./node/commonjs/cjs-standalone-nested-require.js";
import { getDefaultEnvironment } from "./env.js";
import { isRequireMiss } from "./node/commonjs/cjs-request-error.js";
import {
  type ExportConditions,
  COMMAND_CONDITIONS,
  NODE_CONDITIONS,
  PAGE_CONDITIONS,
  exportTarget,
  invalidManifest,
  matchSubpathImports,
} from "./node/resolve/package-conditions.js";
import { BrowserFiles, type BrowserManifest } from "./resolve/browser-files.js";
import { resolveConsumerDrivenImports } from "./resolve/consumer-driven-barrels.js";
import {
  importSpecifier,
  jsdocImportSpecifiers,
  parseModule,
  staticRequireSpecifiers,
} from "./resolve/module-specifiers.js";
import { ProjectFiles } from "./resolve/project-files.js";
import { isStaticFile, StaticFiles } from "./resolve/static-files.js";
import {
  requirePackageFailure,
  StaticPackageImports,
  type PackageErrors,
  type PackageFailure,
} from "./node/resolve/package-errors.js";
import { projectGuestFilename } from "./resolve/keyed-project-graph.js";
import { isWasiCommand, requestedCompileTarget } from "./target-profile.js";

export { type KeyedProjectGraph, keyedProjectGraph } from "./resolve/keyed-project-graph.js";

interface PackageScope {
  readonly directory: string;
  readonly invalid?: boolean;
  /** What the manifest's JSON holds: null, or a value whose members may have any type. */
  readonly manifest: (BrowserManifest & { readonly imports?: unknown; readonly type?: unknown }) | null;
}

export interface ModuleResolutionDiagnostic {
  message: string;
  file: string;
  line: number;
  column: number;
  severity: "error";
}

// Filesystem access goes through the environment adapter (#1096).
// This module no longer probes `typeof window` / `typeof process` directly
// and no longer uses top-level `await` — `getDefaultEnvironment()` is fully
// synchronous, which lets embedders import the resolver without forcing the
// whole module graph through async initialization.
function getFs(): typeof import("node:fs") | null {
  return getDefaultEnvironment().fs;
}

/**
 * Module resolver that uses TypeScript's built-in `ts.resolveModuleName()`
 * to resolve bare specifiers (e.g., "lodash") and relative specifiers
 * (e.g., "./utils") to actual file paths on disk.
 */
export class ModuleResolver {
  private readonly projectFiles = new ProjectFiles();
  private compilerOptions: ts.CompilerOptions;
  private host: ts.ModuleResolutionHost;
  private externals: Set<string>;
  private extensions: string[];
  private resolveCache = new Map<string, string | null>();
  private resolvedImports = new Map<string, Map<string, string>>();
  private readonly diagnostics: ModuleResolutionDiagnostic[] = [];
  private readonly staticFiles = new StaticFiles({
    diagnostics: this.diagnostics,
    canonicalize: (filePath) => this.canonicalize(filePath),
    read: (filePath) => getFs()!.readFileSync(filePath, "utf-8"),
  });
  /** Whether pure barrels may be expanded from their consumers' named demand. */
  readonly consumerDrivenBarrels: boolean;
  /**
   * (#6563) Target-dependent source fold applied to every file as it is read,
   * before the CJS rewrite and the dependency scan. Identity except under
   * `--target standalone`, whose `process.env` is always empty and which has
   * no host `require` (#6666: a function-nested `require("Y")` is linked into
   * the static graph, see `cjs-standalone-nested-require.ts`).
   */
  readonly foldSource: (source: string, filePath: string) => string;
  /** Every `process.env` read folded, for the graph that links `require` calls itself (`cjs-loader-graph.ts`). */
  readonly foldEnvironment: (source: string, others: OtherNames) => string;
  private readonly conditions: ExportConditions;
  private readonly packageScopes = new Map<string, PackageScope | null>();
  readonly packageErrors?: PackageErrors;
  /** Only IDs that went through the package map can trigger a runtime warning. */
  readonly packageRequests?: Set<string>;
  readonly packageImports?: StaticPackageImports;
  private readonly logicalLookup: NonNullable<CompileOptions["resolve"]>["preserveSymlinks"];
  private preserved?: Set<string>;
  private readonly packageMap: NonNullable<CompileOptions["resolve"]>["packageMap"];
  /** What packages name for a page, for a program that runs on one. */
  readonly browserFiles: BrowserFiles | undefined;
  /**
   * Create a resolver rooted at a directory.
   *
   * @param rootDir - Directory that bare and relative specifiers resolve against.
   * @param options - Compile options; reads `externals` and `resolve.*`.
   */
  constructor(
    private rootDir: string,
    options?: CompileOptions,
  ) {
    this.externals = new Set(options?.externals ?? []);
    this.packageMap = options?.resolve?.packageMap;
    this.logicalLookup = options?.resolve?.preserveSymlinks;
    this.extensions = options?.resolve?.extensions ?? [".ts", ".tsx", ".d.ts"];
    this.consumerDrivenBarrels = options?.resolve?.consumerDrivenBarrels === true;
    const command = options?.platform === "node" && isWasiCommand(options);
    if ((!this.packageMap || options?.resolve?.projectRoot) && command && !this.consumerDrivenBarrels) {
      this.packageErrors = [];
      if (this.packageMap && options?.resolve?.experimentalPackageMap) {
        this.packageRequests = new Set();
        if (options.resolve.moduleEval !== undefined)
          this.packageImports = new StaticPackageImports(options.resolve.experimentalPackageMap === "quiet");
      }
    }
    const define = options?.define;
    const target = requestedCompileTarget(options);
    const isForPage = options?.platform === "web";
    this.conditions = isForPage ? PAGE_CONDITIONS : command ? COMMAND_CONDITIONS : NODE_CONDITIONS;
    this.browserFiles = isForPage ? new BrowserFiles((filePath) => this.packageScope(filePath)) : undefined;
    this.foldEnvironment = (source, others) => foldStandaloneProcessEnv(source, define, others);
    this.foldSource =
      target === "standalone"
        ? (source, filePath) =>
            hoistStandaloneNestedRequires(
              foldStandaloneProcessEnvBranches(source, define),
              (specifier) => this.resolve(specifier, filePath) !== null,
            )
        : (source) => source;

    this.host = {
      fileExists: (fileName) => this.projectFiles.isFile(fileName),
      readFile: (fileName) => {
        try {
          return getFs()!.readFileSync(fileName, "utf-8");
        } catch {
          return undefined;
        }
      },
      directoryExists: (dirName) => this.projectFiles.isDirectory(dirName),
      getCurrentDirectory: () => rootDir,
      getDirectories: (dirPath) => {
        try {
          return getFs()!
            .readdirSync(dirPath, { withFileTypes: true })
            .filter((d) => d.isDirectory())
            .map((d) => d.name);
        } catch {
          return [];
        }
      },
      realpath: this.projectFiles.realpath,
    };

    // Build compiler options for TS resolver
    const moduleDirs = options?.resolve?.modules ?? ["node_modules"];
    this.compilerOptions = {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Node10,
      allowJs: options?.allowJs === true,
      checkJs: options?.allowJs === true,
      baseUrl: rootDir,
      rootDir,
      // Allow TS to find types in the specified module directories
      typeRoots: moduleDirs.map((d) => (path.isAbsolute(d) ? d : path.resolve(rootDir, d))),
      // Try to load tsconfig.json paths if available
      ...this.loadTsconfigPaths(),
    };
  }

  /** The `paths` and `baseUrl` that the `tsconfig.json` of the root directory states or inherits. */
  private loadTsconfigPaths(): Partial<ts.CompilerOptions> {
    const tsconfigPath = path.join(this.rootDir, "tsconfig.json");
    if (!this.host.fileExists(tsconfigPath)) return {};
    const { config, error } = ts.readConfigFile(tsconfigPath, this.host.readFile);
    if (error || !config) return {};

    // The files of the project are of no interest, so nothing looks for them on the disk.
    const host = { ...this.host, useCaseSensitiveFileNames: true, readDirectory: () => [] };
    const { paths, baseUrl } = ts.parseJsonConfigFileContent(config, host, this.rootDir).options;
    return { ...(paths && { paths }), ...(baseUrl && { baseUrl }) };
  }

  /** A dynamic import can name a JSON file that will only exist in the
   * guest. Probing that case must not diagnose a missing static require. */
  hasImportTarget(id: string, owner: string): boolean {
    if (
      isStaticFile(id) &&
      id.endsWith(".json") &&
      !this.projectFiles.isFile(path.resolve(path.dirname(this.identity(owner)), id))
    )
      return false;
    return this.resolve(id, owner, "esm-import") !== null;
  }

  /**
   * Resolve a module specifier to a file path.
   *
   * @param specifier - The import specifier (e.g., "lodash", "./utils")
   * @param containingFile - The file that contains the import statement
   * @param edge - `"esm-import"` for an ESM `import`/`export … from` edge of a
   *   pure-ESM file (#6855): a bare specifier then honours the package's
   *   `exports` map under the `import` condition. Omitted for `require` edges.
   * @returns The resolved file path, or null if the module is external or not found
   */
  resolve(specifier: string, containingFile: string, edge?: "esm-import"): string | null {
    // Check if the package is in the externals list
    const pkgName = getBarePackageName(specifier);
    if (pkgName && this.externals.has(pkgName)) {
      return null;
    }

    // pnpm dependencies normally resolve from their physical location (#3654).
    // Only explicit logical identities change the importer base.
    const resolutionContainingFile = this.identity(containingFile);

    // Build a cache key from the canonical importer identity.
    const esmExports = edge === "esm-import" && pkgName !== null;
    const cacheKey = `${esmExports ? "i" : "r"}${resolutionContainingFile}\0${specifier}`;
    if (this.resolveCache.has(cacheKey)) {
      return this.resolveCache.get(cacheKey)!;
    }

    const remember = (file: string | null) => {
      this.resolveCache.set(cacheKey, file);
      if (file !== null) this.recordResolvedImport(resolutionContainingFile, specifier, file);
      return file;
    };
    if (this.packageMap && this.isMappedRequest(specifier)) {
      try {
        if (!esmExports) this.packageRequests?.add(specifier);
        const file = this.packageMap(specifier, resolutionContainingFile, esmExports ? "import" : "require");
        if (esmExports) this.packageImports?.record(containingFile);
        if (file === null) return remember(null);
        if (typeof file !== "string") {
          if ("importError" in file) {
            if (!esmExports || !this.packageImports) throw Error(file.importError);
            this.packageImports.record(containingFile, file.importError);
            return remember(null);
          }
          const parent = projectGuestFilename(this.canonicalize(this.rootDir), resolutionContainingFile);
          if (!this.packageErrors || !parent || esmExports) throw Error(file.code + ": " + file.message);
          this.packageErrors.push({ parent, id: specifier, failure: file });
          return remember(null);
        }
        if (!path.isAbsolute(file) || !this.projectFiles.isFile(file) || file.endsWith(".node"))
          throw Error(`Invalid package map target for ${specifier}: ${file}`);
        return remember(this.logicalLookup ? this.preserve(file) : this.canonicalize(file));
      } catch (error) {
        this.diagnostics.push({ file: containingFile, line: 1, column: 1, severity: "error", message: String(error) });
        return remember(null);
      }
    }

    if (esmExports && !specifier.startsWith("#")) {
      const selection = this.packageExport(pkgName, specifier, resolutionContainingFile);
      if (selection) {
        const { file } = selection;
        if (file && this.projectFiles.isFile(file)) return remember(this.host.realpath?.(file) ?? file);
        if (this.conditions === COMMAND_CONDITIONS) return remember(null);
      }
    }

    // Commands use exact package imports. Bundlers may still use a tsconfig
    // paths alias if the package does not declare this name.
    if (specifier.startsWith("#")) {
      const command = this.conditions === COMMAND_CONDITIONS;
      if (command && (specifier === "#" || specifier.endsWith("/"))) return remember(null);
      if (command || (!specifier.startsWith("#/") && specifier !== "#")) {
        const resolved = this.resolveSubpathImport(specifier, resolutionContainingFile, edge);
        if (resolved !== null || (esmExports && command)) return remember(resolved);
      }
    }

    // Static relative JSON requires are compile-time modules, not filesystem
    // capabilities exposed to Wasm. Handle them before TypeScript's script
    // resolver, which intentionally ignores JSON without resolveJsonModule. (#9504) Nor does it know Python.
    if (isStaticFile(specifier)) {
      return remember(this.staticFiles.resolve(specifier, resolutionContainingFile));
    }

    // Use TypeScript's module resolution
    const result = ts.resolveModuleName(specifier, resolutionContainingFile, this.compilerOptions, this.host);

    let resolved: string | null = null;
    if (result.resolvedModule) {
      resolved = result.resolvedModule.resolvedFileName;
      // Normalize the path
      resolved = this.host.realpath?.(path.resolve(resolved)) ?? path.resolve(resolved);

      // A relative import names the runtime body, even when TypeScript answers
      // with the declaration file beside it: `./moment.js` or `./isNaN` in a
      // package that ships `isNaN.js` and `isNaN.d.ts`. Without the body the
      // graph walker would compile only the ambient signature. A declaration
      // file with no body beside it stays.
      if (!pkgName && (/^\.{1,2}(\/|$)/.test(specifier) || path.isAbsolute(specifier))) {
        const body = resolved.replace(/\.d\.([cm]?)ts$/i, ".$1js");
        if (body !== resolved && this.projectFiles.isFile(body)) resolved = this.host.realpath?.(body) ?? body;
      }

      // TypeScript's standard resolver prefers `.d.ts` declarations over
      // implementation bodies in two cases relevant to js2wasm:
      //   1. `@types/<pkg>` declaration packages distinct from the impl
      //      package (see issue #1060).
      //   2. Self-typed packages with a `types` condition in `exports`
      //      (e.g. ESLint's `{"types": "./lib/types/index.d.ts",
      //      "default": "./lib/api.js"}`) — see issue #1559.
      // For js2wasm's multi-file compile path we need the implementation
      // body, not just the type signatures — otherwise the import site
      // compiles to a stub that never calls the real function. When we
      // detect a `.d.ts` resolution for a bare-package specifier, try to
      // locate the matching `.js` / `.mjs` / `.cjs` / `.ts` body in a
      // sibling `node_modules/<pkg>/<subpath>` and return that instead.
      // If no implementation body is found (declaration-only package),
      // the `.d.ts` is kept and codegen falls back to extern stubs.
      if (pkgName && (/[/\\]@types[/\\]/.test(resolved) || /\.d\.[cm]?ts$/.test(resolved))) {
        const implPath = this.findImplementationBody(pkgName, specifier, resolutionContainingFile);
        if (implPath) {
          resolved = this.host.realpath?.(implPath) ?? implPath;
        }
      }
    }

    return remember(resolved);
  }

  private isMappedRequest(id: string): boolean {
    return (
      !!getBarePackageName(id) &&
      !id.startsWith("#") &&
      !id.startsWith("node:") &&
      !path.isAbsolute(id) &&
      !getDefaultEnvironment().module?.isBuiltin(id)
    );
  }

  /** The file Node's own `require(specifier)` loads in `containingFile`; null for a built-in, an addon, an external or a miss. */
  resolveRequire(specifier: string, containingFile: string): string | null {
    return this.lookupRequire(specifier, containingFile) ?? null;
  }

  /** Only a real MODULE_NOT_FOUND is a miss. A caller that runs under the
   * original filenames can receive a proven package rejection before the
   * command loader translates its paths into the virtual filesystem. */
  lookupRequire(
    specifier: string,
    containingFile: string,
    paths?: string[],
    onPackageError?: (failure: PackageFailure) => void,
  ): string | null | undefined {
    const requireFrom = getDefaultEnvironment().module?.createRequire;
    if (this.isExternal(specifier)) return;
    if (this.packageMap && this.isMappedRequest(specifier)) return this.resolve(specifier, containingFile);
    if (this.logicalLookup) {
      const target = this.logicalLookup(specifier, containingFile, paths);
      if (target === null) return null;
      if (path.isAbsolute(target) && !target.endsWith(".node")) return this.preserve(target);
      return;
    }
    if (!requireFrom) return;
    try {
      const target = requireFrom(containingFile).resolve(specifier, paths ? { paths } : undefined);
      if (path.isAbsolute(target) && !target.endsWith(".node")) return this.canonicalize(target);
    } catch (error) {
      if (isRequireMiss(error, specifier, containingFile)) return null;
      if (this.packageErrors && !paths && getBarePackageName(specifier)) {
        const root = this.canonicalize(this.rootDir);
        const parent = projectGuestFilename(root, containingFile);
        const failure = parent && requirePackageFailure(error, root, specifier);
        if (parent && failure) {
          if (onPackageError) {
            const { message, path } = error as Error & { path?: string };
            onPackageError({ code: failure.code, message, ...(failure.path && { path }) });
          } else if (!this.packageErrors.some((item) => item.parent === parent && item.id === specifier))
            this.packageErrors.push({ parent, id: specifier, failure });
          return null;
        }
      }
    }
  }

  /** What a `require` in an ES module or a TypeScript file loads; only for a package do conditions tell it from an import. */
  resolveRequireInModule(specifier: string, containingFile: string): string | null {
    // A rewritten require still needs the Node loader for relative aliases under --preserve-symlinks.
    if (this.logicalLookup) return this.resolveRequire(specifier, containingFile);
    const inPackage = getBarePackageName(specifier) && this.resolveRequire(specifier, containingFile);
    return inPackage || this.resolve(specifier, containingFile);
  }

  /** The `type` of the package `filePath` belongs to, which tells Node how to load its `.js` files. */
  packageType(filePath: string): string | undefined {
    const type = this.packageScope(filePath)?.manifest?.type;
    return typeof type === "string" ? type : undefined;
  }

  private recordResolvedImport(containingFile: string, specifier: string, resolved: string): void {
    let imports = this.resolvedImports.get(containingFile);
    if (!imports) {
      imports = new Map();
      this.resolvedImports.set(containingFile, imports);
    }
    imports.set(specifier, resolved);
  }

  /** Only paths selected by the Node loader or a preserved main keep their logical spelling. */
  preserve(file: string): string {
    (this.preserved ??= new Set()).add(file);
    return file;
  }

  private identity(file: string): string {
    return this.preserved?.has(file) ? file : (this.host.realpath?.(file) ?? file);
  }

  /** Identity shared by the graph, cache and require.resolve. */
  canonicalize(filePath: string): string {
    return this.identity(path.resolve(filePath));
  }

  /**
   * Return the resolved import edges recorded while walking one source file.
   * compileProject threads these exact edges into its virtual TypeScript host
   * instead of asking the in-memory host to rediscover pnpm's filesystem.
   */
  getResolvedImports(containingFile: string): ReadonlyMap<string, string> {
    return this.resolvedImports.get(this.canonicalize(containingFile)) ?? new Map();
  }

  /** Return the synthesized JavaScript module for a parsed static JSON file. */
  getStaticJsonSource(filePath: string): string | undefined {
    return this.staticFiles.jsonSource(this.canonicalize(filePath));
  }

  /** Return source-qualified resolver failures collected during graph expansion. */
  getDiagnostics(): readonly ModuleResolutionDiagnostic[] {
    return this.diagnostics;
  }

  /**
   * When `ts.resolveModuleName` returned a file under `@types/<pkg>/`,
   * attempt to find the matching real implementation body in a sibling
   * `node_modules/<pkg>/` directory and return its absolute path, or null
   * if no implementation file can be located.
   *
   * Handles both standard npm layouts (`node_modules/<pkg>/...`) and pnpm
   * layouts (where `@types/<pkg>` lives under `.pnpm/` but the real package
   * is still hoisted to the top-level `node_modules/<pkg>`). The search
   * walks up from `containingFile` through parent directories looking for
   * each candidate — this matches Node's own module resolution walk.
   */
  private findImplementationBody(pkgName: string, specifier: string, containingFile: string): string | null {
    const fs = getFs();
    if (!fs) return null;

    // Extract the subpath within the package. For "lodash-es/identity.js",
    // pkgName="lodash-es" and subpath="identity.js". For scoped packages
    // like "@scope/pkg/sub", pkgName="@scope/pkg" and subpath="sub".
    const afterPkg = specifier.slice(pkgName.length).replace(/^\//, "");

    // Candidate extensions to probe when the specifier has no extension,
    // or when the specifier's .js needs to be mapped to a real file on
    // disk (some packages ship source as .ts/.mjs alongside .d.ts stubs).
    const probeExtensions = ["", ".js", ".mjs", ".cjs", ".ts"];

    // Walk up from the containing file's directory looking for a
    // `node_modules/<pkgName>/<subpath>` match. This mirrors Node's module
    // resolution and correctly handles pnpm / workspace layouts where
    // `@types/<pkg>` and `<pkg>` may be hoisted to different levels.
    let dir = path.dirname(containingFile);
    const root = path.parse(dir).root;
    const seenDirs = new Set<string>();
    while (!seenDirs.has(dir)) {
      seenDirs.add(dir);
      const pkgRoot = path.join(dir, "node_modules", pkgName);
      if (this.projectFiles.isDirectory(pkgRoot)) {
        const found = this.probeImplementationPath(pkgRoot, afterPkg, probeExtensions);
        if (found) return found;
      }
      if (dir === root) break;
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }

    // Fall back to rootDir/node_modules/<pkg> in case the containing file
    // lives outside the normal project tree (e.g. synthetic test inputs).
    const rootPkg = path.join(this.rootDir, "node_modules", pkgName);
    if (this.projectFiles.isDirectory(rootPkg)) {
      const found = this.probeImplementationPath(rootPkg, afterPkg, probeExtensions);
      if (found) return found;
    }
    return null;
  }

  /** A package with its own exports map decides which files are public.
   * Undefined leaves the ordinary package lookup in charge. */
  private packageExport(pkgName: string, specifier: string, containingFile: string) {
    const self = this.conditions === COMMAND_CONDITIONS ? this.packageScope(containingFile) : null;
    const own = self?.manifest?.name === pkgName && self.manifest.exports != null;
    const root = own ? self.directory : this.findPackageRoot(pkgName, containingFile);
    if (!root) return;
    const manifest = path.join(root, "package.json");
    // findPackageRoot already verified that the manifest exists. Share it
    // with the package type lookup and all other subpaths of this package.
    const scope = own ? self : this.packageScope(manifest);
    const field = scope?.directory === root ? scope.manifest?.exports : undefined;
    const subpath = "." + specifier.slice(pkgName.length);
    if (!scope?.invalid && field == null) return;
    const target = scope?.invalid ? invalidManifest(specifier) : exportTarget(field, subpath, this.conditions.exports);
    const file =
      typeof target === "string" && target.startsWith("./") && !/(?:^|\/)\.\.(?:\/|$)/.test(target)
        ? path.resolve(root, target)
        : null;
    return { file, manifest, subpath, target };
  }

  /** A dynamic import reports an export-map rejection at the call site.
   * Preserve the same resolution and cache key as a static ES import. */
  dynamicPackage(
    id: string,
    owner: string,
    importer?: string,
  ): string | { missing: string } | { code: string; message: string } | undefined {
    const name = getBarePackageName(id);
    if (!name || this.isExternal(id) || this.packageImports) return;
    const target = this.resolve(id, owner, "esm-import");
    if (target) return target;
    if (this.packageMap) return;
    const guest = (file: string) => projectGuestFilename(this.canonicalize(this.rootDir), file);
    const parent = guest(owner);
    if (!parent) return;
    const suffix = " imported from " + parent;
    if (id.startsWith("#")) {
      if (id === "#" || id.endsWith("/"))
        return {
          code: "ERR_INVALID_MODULE_SPECIFIER",
          message: `Invalid module "${id}" is not a valid internal imports specifier name` + suffix,
        };
      const scope = this.packageScope(owner);
      const file = scope && path.join(scope.directory, "package.json");
      const manifest = file && guest(file);
      if (scope && file && manifest) {
        const selected = this.packageImport(scope, id);
        if (selected && typeof selected === "object")
          return { code: selected.code, message: selected.message(manifest, parent) };
        if (selected?.startsWith("./")) return { missing: scope.directory + path.sep + selected.slice(2) };
        if (selected && !selected.startsWith("#")) return this.dynamicPackage(selected, file, parent);
      }
      const where = manifest ? " in package " + manifest : "";
      return {
        code: "ERR_PACKAGE_IMPORT_NOT_DEFINED",
        message: "Package import specifier " + JSON.stringify(id) + " is not defined" + where + suffix,
      };
    }
    const selection = this.packageExport(name, id, owner);
    if (selection) {
      const manifest = guest(selection.manifest);
      if (!manifest) return;
      const chosen = selection.target;
      if (chosen && typeof chosen === "object")
        return { code: chosen.code, message: chosen.message(manifest, parent, importer) };
      if (selection.file && typeof chosen === "string")
        return { missing: path.dirname(selection.manifest) + path.sep + chosen.slice(2) };
      const reason =
        selection.subpath === "."
          ? 'No "exports" main defined in '
          : `Package subpath '${selection.subpath}' is not defined by "exports" in `;
      return { code: "ERR_PACKAGE_PATH_NOT_EXPORTED", message: reason + manifest + suffix };
    }
    if (!this.findPackageRoot(name, owner))
      return { code: "ERR_MODULE_NOT_FOUND", message: "Cannot find package '" + name + "'" + suffix };
  }

  /** Node's package lookup: the nearest `node_modules/<pkgName>` above the importer. */
  private findPackageRoot(pkgName: string, containingFile: string): string | null {
    let dir = path.dirname(containingFile);
    for (;;) {
      const pkgRoot = path.join(dir, "node_modules", pkgName);
      if (this.projectFiles.isFile(path.join(pkgRoot, "package.json"))) return this.host.realpath?.(pkgRoot) ?? pkgRoot;
      const parent = path.dirname(dir);
      if (parent === dir) return null;
      dir = parent;
    }
  }

  /**
   * Given a package root (e.g. `.../node_modules/lodash-es`) and a subpath
   * from a specifier (e.g. `identity.js` or `identity` or ``), attempt to
   * locate the implementation file on disk using the probe extensions.
   */
  private probeImplementationPath(pkgRoot: string, afterPkg: string, exts: readonly string[]): string | null {
    // Bare specifier (no subpath): read package.json `main` / `module`.
    if (afterPkg === "") {
      const pkgJsonPath = path.join(pkgRoot, "package.json");
      if (this.projectFiles.isFile(pkgJsonPath)) {
        try {
          const pkg = JSON.parse(getFs()!.readFileSync(pkgJsonPath, "utf-8"));
          const mainField: string | undefined = pkg.module ?? pkg.main;
          if (typeof mainField === "string" && mainField.length > 0) {
            const mainPath = path.resolve(pkgRoot, mainField);
            if (this.projectFiles.isFile(mainPath)) return mainPath;
            for (const ext of exts) {
              if (ext === "") continue;
              const withExt = mainPath + ext;
              if (this.projectFiles.isFile(withExt)) return withExt;
            }
          }
        } catch {
          // Malformed package.json — fall through to index probes
        }
      }
      // Fall back to index.{js,mjs,cjs,ts}
      for (const ext of exts) {
        if (ext === "") continue;
        const indexPath = path.join(pkgRoot, "index" + ext);
        if (this.projectFiles.isFile(indexPath)) return indexPath;
      }
      return null;
    }

    // Subpath specifier: try the exact path first, then strip `.d.ts` or
    // probe additional extensions.
    const direct = path.join(pkgRoot, afterPkg);
    if (this.projectFiles.isFile(direct)) return direct;

    // If the specifier ended in `.js` but only a `.ts` body exists on disk,
    // swap the extension.
    if (afterPkg.endsWith(".js")) {
      const asTs = path.join(pkgRoot, afterPkg.slice(0, -3) + ".ts");
      if (this.projectFiles.isFile(asTs)) return asTs;
      const asMjs = path.join(pkgRoot, afterPkg.slice(0, -3) + ".mjs");
      if (this.projectFiles.isFile(asMjs)) return asMjs;
    }

    // A dot does not make an extension: `get-proto/Object.getPrototypeOf`.
    for (const ext of exts) {
      if (ext !== "" && this.projectFiles.isFile(direct + ext)) return direct + ext;
    }
    return null;
  }

  private packageImport(scope: PackageScope, specifier: string) {
    const imports = scope.manifest?.imports;
    if (!imports || typeof imports !== "object" || Array.isArray(imports)) return null;
    return matchSubpathImports(imports as Record<string, unknown>, specifier, this.conditions.imports);
  }

  /** A command resolves relative import targets exactly. A bare redirect
   * starts at the declaring manifest, even for an importer in a subfolder. */
  private resolveSubpathImport(specifier: string, containingFile: string, edge?: "esm-import"): string | null {
    const scope = this.packageScope(containingFile);
    if (!scope) return null;
    const target = this.packageImport(scope, specifier);
    if (typeof target !== "string" || !target || target.startsWith("#")) return null;
    const command = this.conditions === COMMAND_CONDITIONS;
    if (!target.startsWith("./") && !target.startsWith("../"))
      return command
        ? this.resolve(target, path.join(scope.directory, "package.json"), edge)
        : this.resolve(target, containingFile);
    if (command && edge) {
      const file = path.resolve(scope.directory, target);
      return this.projectFiles.isFile(file) ? (this.host.realpath?.(file) ?? file) : null;
    }
    return this.probeImplementationPath(scope.directory, target.replace(/^\.\//, ""), [
      "",
      ".js",
      ".mjs",
      ".cjs",
      ".ts",
    ]);
  }

  /** The nearest `package.json` at or above `containingFile`, if there is one that can be parsed. */
  private packageScope(containingFile: string): PackageScope | null {
    const base = path.dirname(containingFile);
    const cached = this.packageScopes.get(base);
    if (cached !== undefined) return cached;
    const scope = this.findScope(base);
    this.packageScopes.set(base, scope);
    return scope;
  }

  private findScope(dir: string): PackageScope | null {
    for (;;) {
      if (this.conditions === COMMAND_CONDITIONS && path.basename(dir) === "node_modules") return null;
      const file = path.join(dir, "package.json");
      if (this.projectFiles.isFile(file)) {
        try {
          return { directory: dir, manifest: JSON.parse(getFs()!.readFileSync(file, "utf-8")) };
        } catch (error) {
          if (error instanceof SyntaxError && this.conditions === COMMAND_CONDITIONS)
            return { directory: dir, manifest: null, invalid: true };
          return null;
        }
      }
      const parent = path.dirname(dir);
      if (parent === dir) return null;
      dir = parent;
    }
  }

  /**
   * Check if a specifier refers to an external package.
   */
  isExternal(specifier: string): boolean {
    const pkgName = getBarePackageName(specifier);
    return pkgName !== null && this.externals.has(pkgName);
  }
}

/**
 * Extract the bare package name from a specifier.
 * Returns null for relative/absolute paths.
 *
 * Examples:
 * - "lodash" → "lodash"
 * - "lodash/fp" → "lodash"
 * - "@scope/pkg" → "@scope/pkg"
 * - "@scope/pkg/sub" → "@scope/pkg"
 * - "./utils" → null
 * - "/absolute/path" → null
 */
export function getBarePackageName(specifier: string): string | null {
  if (specifier.startsWith(".") || specifier.startsWith("/")) {
    return null;
  }

  if (specifier.startsWith("@")) {
    // Scoped package: @scope/pkg or @scope/pkg/sub
    const parts = specifier.split("/");
    if (parts.length >= 2) {
      return `${parts[0]}/${parts[1]}`;
    }
    return specifier;
  }

  // Regular package: pkg or pkg/sub
  const slashIdx = specifier.indexOf("/");
  if (slashIdx === -1) return specifier;
  return specifier.slice(0, slashIdx);
}

/**
 * Recursively resolve all imports starting from an entry file,
 * building a complete dependency graph.
 *
 * Files are returned in topological order (deps first, importers last,
 * entry last). This is essential for module-init code generation:
 * top-level statements that depend on imported variables must run
 * after their dependencies' top-level statements (#1109).
 *
 * Cycles are tolerated — when re-entering a node we drop the back-edge
 * and continue the post-order walk. The result mirrors ES module
 * evaluation order: each module's body runs after its imports' bodies,
 * with cycles broken by the first-seen position.
 *
 * @returns A map of file paths to source contents (including the entry file)
 */
export function resolveAllImports(entryFile: string, resolver: ModuleResolver): Map<string, string> {
  if (resolver.consumerDrivenBarrels) {
    return resolveConsumerDrivenImports(entryFile, resolver, (filePath) => {
      const synthesized = resolver.getStaticJsonSource(filePath);
      if (synthesized !== undefined) return synthesized;
      try {
        return resolver.foldSource(getFs()!.readFileSync(filePath, "utf-8"), filePath);
      } catch {
        return undefined;
      }
    });
  }

  const resolved = new Map<string, string>();
  const visited = new Set<string>();
  const onStack = new Set<string>();

  function visit(filePath: string): void {
    const canonicalPath = resolver.canonicalize(filePath);
    if (visited.has(canonicalPath) || onStack.has(canonicalPath)) return;
    onStack.add(canonicalPath);

    let content = resolver.getStaticJsonSource(canonicalPath);
    if (content === undefined) {
      try {
        content = resolver.foldSource(getFs()!.readFileSync(canonicalPath, "utf-8"), canonicalPath);
      } catch {
        // File not found — skip (TS will report errors)
        onStack.delete(canonicalPath);
        return;
      }
    }

    // Rewrite CJS `const X = require('Y')` to ESM `import X from 'Y'` so the
    // dependency-walk below picks up CommonJS modules' transitive deps the same
    // way it picks up ESM ones (#1279).
    const rewritten = rewriteCjsRequire(content);
    // (#6855) Only a file the rewrite left untouched is pure ESM: its import /
    // export-from edges are real ESM `import`s, resolved through `exports`
    // under the `import` condition. A rewritten `require` keeps Node10.
    const esmEdge = rewritten === content ? "esm-import" : undefined;
    content = rewritten;

    // Visit dependencies first (post-order DFS) so their content lands
    // in `resolved` before this file's content. This produces a true
    // topological order: deps before importers, entry last.
    const resolveAndVisit = (specifier: string, edge?: "esm-import"): void => {
      const resolvedPath = resolver.resolve(specifier, canonicalPath, edge);
      if (resolvedPath) visit(resolvedPath);
    };
    for (const stmt of parseModule(canonicalPath, content).statements) {
      const specifier = importSpecifier(stmt);
      if (specifier !== undefined) resolveAndVisit(specifier, esmEdge);
      for (const required of staticRequireSpecifiers(stmt)) resolveAndVisit(required);
    }
    for (const specifier of jsdocImportSpecifiers(content)) resolveAndVisit(specifier);

    visited.add(canonicalPath);
    onStack.delete(canonicalPath);
    resolved.set(canonicalPath, content);
  }

  visit(path.resolve(entryFile));
  return resolved;
}
