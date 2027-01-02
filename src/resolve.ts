// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import * as path from "path";
import { ts } from "./ts-api.js";
import type { CompileOptions } from "./index.js";
import { rewriteCjsRequire } from "./cjs-rewrite.js";
import {
  foldStandaloneProcessEnv,
  foldStandaloneProcessEnvBranches,
  type OtherNames,
} from "./cjs-standalone-env-fold.js";
import { hoistStandaloneNestedRequires } from "./cjs-standalone-nested-require.js";
import { getDefaultEnvironment } from "./env.js";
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
import { requestedCompileTarget } from "./target-profile.js";

export { type KeyedProjectGraph, keyedProjectGraph } from "./resolve/keyed-project-graph.js";

interface PackageScope {
  readonly directory: string;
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
  /** (#11116) Those options with the `paths` of the project alone, without the root directory as a place to look in. */
  private pathOptions: ts.CompilerOptions | undefined;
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
    this.extensions = options?.resolve?.extensions ?? [".ts", ".tsx", ".d.ts"];
    this.consumerDrivenBarrels = options?.resolve?.consumerDrivenBarrels === true;
    const define = options?.define;
    const target = requestedCompileTarget(options);
    const isForPage = options?.platform === "web";
    this.conditions = isForPage ? PAGE_CONDITIONS : NODE_CONDITIONS;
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
    const mapping = this.loadTsconfigPaths();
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
      ...mapping,
    };
    if (mapping.paths) this.pathOptions = { ...this.compilerOptions, baseUrl: mapping.baseUrl };
  }

  /** The `paths`, the folder they start from and the `baseUrl` that the `tsconfig.json` of the root directory states or inherits. */
  private loadTsconfigPaths(): Partial<ts.CompilerOptions> {
    const tsconfigPath = path.join(this.rootDir, "tsconfig.json");
    if (!this.host.fileExists(tsconfigPath)) return {};
    const { config, error } = ts.readConfigFile(tsconfigPath, this.host.readFile);
    if (error || !config) return {};

    // The files of the project are of no interest, so nothing looks for them on the disk.
    const host = { ...this.host, useCaseSensitiveFileNames: true, readDirectory: () => [] };
    const { paths, baseUrl, pathsBasePath } = ts.parseJsonConfigFileContent(config, host, this.rootDir).options;
    return { ...(paths && { paths, pathsBasePath }), ...(baseUrl && { baseUrl }) };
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

    // Resolve from the importer's physical location. Package managers such as
    // pnpm expose packages through symlinks, but a dependency's private
    // node_modules tree lives beside the physical package in the store. Node
    // resolves from that physical context; using the logical symlink path makes
    // sibling dependencies such as eslint-scope disappear (#3654).
    const resolutionContainingFile = this.host.realpath?.(containingFile) ?? containingFile;

    // Build a cache key from the canonical importer identity.
    const esmExports = edge === "esm-import" && pkgName !== null;
    const cacheKey = `${resolutionContainingFile}::${specifier}${esmExports ? "::esm" : ""}`;
    if (this.resolveCache.has(cacheKey)) {
      return this.resolveCache.get(cacheKey)!;
    }

    // Package `imports` ("#" subpath imports) are invisible to the Node10
    // resolver this class pins, so `#universal/assert` resolved to null and the
    // graph walker silently dropped the whole edge.
    const isSubpathImport = specifier.startsWith("#") && !specifier.startsWith("#/") && specifier !== "#";
    const stated =
      this.resolveMappedPath(specifier, resolutionContainingFile) ??
      (esmExports ? this.resolvePackageExports(pkgName, specifier, resolutionContainingFile) : null) ??
      (isSubpathImport ? this.resolveSubpathImport(specifier, resolutionContainingFile) : null);
    if (stated !== null) {
      this.resolveCache.set(cacheKey, stated);
      this.recordResolvedImport(resolutionContainingFile, specifier, stated);
      return stated;
    }

    // Static relative JSON requires are compile-time modules, not filesystem
    // capabilities exposed to Wasm. Handle them before TypeScript's script
    // resolver, which intentionally ignores JSON without resolveJsonModule. (#9504) Nor does it know Python.
    if (isStaticFile(specifier)) {
      const resolvedFile = this.staticFiles.resolve(specifier, resolutionContainingFile);
      this.resolveCache.set(cacheKey, resolvedFile);
      if (resolvedFile !== null) this.recordResolvedImport(resolutionContainingFile, specifier, resolvedFile);
      return resolvedFile;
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

    this.resolveCache.set(cacheKey, resolved);
    if (resolved !== null) {
      this.recordResolvedImport(resolutionContainingFile, specifier, resolved);
    }
    return resolved;
  }

  /**
   * (#11116) The file of the project that `paths` of its `tsconfig.json` name for the specifier. As in tsc, they come
   * before what a package says of itself, which the project can be, too. What a dependency imports asks its packages first.
   */
  private resolveMappedPath(specifier: string, containingFile: string): string | null {
    if (!this.pathOptions || /^\.{0,2}\//.test(specifier) || /[/\\]node_modules[/\\]/.test(containingFile)) return null;
    const { resolvedModule } = ts.resolveModuleName(specifier, containingFile, this.pathOptions, this.host);
    if (!resolvedModule || resolvedModule.isExternalLibraryImport) return null;
    return /\.d\.[cm]?ts$/.test(resolvedModule.resolvedFileName)
      ? null
      : this.canonicalize(resolvedModule.resolvedFileName);
  }

  /** The file Node's own `require(specifier)` loads in `containingFile`; null for a built-in, an addon, an external or a miss. */
  resolveRequire(specifier: string, containingFile: string): string | null {
    const requireFrom = getDefaultEnvironment().module?.createRequire;
    if (!requireFrom || this.isExternal(specifier)) return null;
    try {
      const target = requireFrom(containingFile).resolve(specifier);
      return path.isAbsolute(target) && !target.endsWith(".node") ? this.canonicalize(target) : null;
    } catch {
      return null;
    }
  }

  /** What a `require` in an ES module or a TypeScript file loads; only for a package do conditions tell it from an import. */
  resolveRequireInModule(specifier: string, containingFile: string): string | null {
    const inPackage =
      getBarePackageName(specifier) &&
      !this.resolveMappedPath(specifier, containingFile) &&
      this.resolveRequire(specifier, containingFile);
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

  /** Return the physical identity used for package-resolution and graph de-duplication. */
  canonicalize(filePath: string): string {
    const absolute = path.resolve(filePath);
    return this.host.realpath?.(absolute) ?? absolute;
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

  /**
   * (#6855) Node's PACKAGE_EXPORTS_RESOLVE for an ESM `import` of a bare
   * specifier: the package's `exports` map under the platform's conditions. TypeScript's Node10 resolver ignores `exports` and answers
   * `main`, which for a dual package is often a UMD/CJS build — stylis's
   * `dist/umd/stylis.js` populates no ESM namespace, so every named import of
   * it read `undefined` (styled-components module init threw "called value is
   * not a function"). Returns null when the package has no `exports`, the
   * subpath does not match, or the target is not a file, so the caller falls
   * back to the unchanged Node10 resolution.
   */
  private resolvePackageExports(pkgName: string, specifier: string, containingFile: string): string | null {
    const found = this.packageNamed(pkgName, containingFile);
    const exportsField = found?.manifest?.exports;
    if (!found || exportsField === undefined || exportsField === null) return null;
    const subpath = `.${specifier.slice(pkgName.length)}`;
    const isSubpathMap =
      typeof exportsField === "object" &&
      !Array.isArray(exportsField) &&
      Object.keys(exportsField).some((key) => key.startsWith("."));
    const target = isSubpathMap
      ? matchSubpathImports(exportsField as Record<string, unknown>, subpath, this.conditions.exports)
      : subpath === "."
        ? resolveImportConditions(exportsField, "", this.conditions.exports)
        : null;
    if (target === null || !target.startsWith("./")) return null;
    const targetPath = path.resolve(found.directory, target);
    if (!this.projectFiles.isFile(targetPath)) return null;
    return this.host.realpath?.(targetPath) ?? targetPath;
  }

  /**
   * Node's package lookup: the importer's own package where it has the name and `exports` (PACKAGE_SELF_RESOLVE), else the
   * nearest `node_modules/<pkgName>` above the importer.
   */
  private packageNamed(pkgName: string, containingFile: string): PackageScope | null {
    const own = this.packageScope(containingFile);
    if (own?.manifest?.name === pkgName && (own.manifest.exports ?? null) !== null) return own;
    let dir = path.dirname(containingFile);
    for (;;) {
      const manifest = path.join(dir, "node_modules", pkgName, "package.json");
      if (this.projectFiles.isFile(manifest)) return this.packageScope(manifest);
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

  /**
   * Resolve a Node package-`imports` specifier (`#universal/assert`) against the
   * nearest enclosing `package.json`.
   *
   * Node only honours these inside the package scope that declares them, so the
   * walk stops at the first `package.json` found above the importer — exactly
   * Node's LOOKUP_PACKAGE_SCOPE. Returns null when there is no scope, no
   * `imports` field, no matching key, or the target names no file on disk; the
   * caller then falls through to ordinary resolution.
   */
  private resolveSubpathImport(specifier: string, containingFile: string): string | null {
    const scope = this.packageScope(containingFile);
    if (scope === null) return null;
    const imports = scope.manifest?.imports;
    if (typeof imports !== "object" || imports === null || Array.isArray(imports)) return null;
    const target = matchSubpathImports(imports as Record<string, unknown>, specifier, this.conditions.imports);
    if (target === null) return null;
    // A relative target names a file inside the declaring package; anything else
    // is an ordinary specifier (`"#deps": "lodash-es"`) and re-enters resolution.
    if (!target.startsWith("./") && !target.startsWith("../")) {
      return target.startsWith("#") ? null : this.resolve(target, containingFile);
    }
    return this.probeImplementationPath(scope.directory, target.replace(/^\.\//, ""), [
      "",
      ".js",
      ".mjs",
      ".cjs",
      ".ts",
    ]);
  }

  /**
   * The nearest `package.json` at or above `containingFile`, if there is one that can be parsed. A folder of packages ends
   * the way up, as in Node: one without a manifest does not belong to the program.
   */
  private packageScope(containingFile: string): PackageScope | null {
    let dir = path.dirname(containingFile);
    const root = path.parse(dir).root;
    for (;;) {
      if (path.basename(dir) === "node_modules") return null;
      const file = path.join(dir, "package.json");
      if (this.projectFiles.isFile(file)) {
        try {
          return { directory: dir, manifest: JSON.parse(getFs()!.readFileSync(file, "utf-8")) };
        } catch {
          return null;
        }
      }
      const parent = path.dirname(dir);
      if (dir === root || parent === dir) return null;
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

/** Which branch of a package's conditional `exports` and `imports` an ESM `import` takes. */
interface ExportConditions {
  readonly exports: ReadonlySet<string>;
  readonly imports: ReadonlySet<string>;
}

/**
 * (#6855) Node's ESM set, so that a program picks the branch Node picks: the dogfood lane compares the two. For
 * `exports` it adds the bundlers' `module`, which names the package's own ESM build. js2wasm links the whole graph into
 * one module the way a bundler does; without it, `@emotion/is-prop-valid` would move from its ESM build to Node's
 * `cjs.mjs` → `cjs.js` CommonJS wrapper. Key order inside the package's conditions object decides, as in Node.
 */
const conditionsOf = (platform: "node" | "browser"): ExportConditions => ({
  exports: new Set(["module", platform, "import", "default"]),
  imports: new Set([platform, "import", "default"]),
});
const NODE_CONDITIONS = conditionsOf("node");
/** Bundlers' set for a page: lit's build for Node has a `document` of its own. */
const PAGE_CONDITIONS = conditionsOf("browser");

/** Resolve a conditions value (string | array | conditions object) to a target. */
function resolveImportConditions(
  value: unknown,
  substitution: string,
  conditions: ReadonlySet<string>,
  depth = 0,
): string | null {
  if (depth > 8) return null;
  if (typeof value === "string") return value.replaceAll("*", substitution);
  if (Array.isArray(value)) {
    for (const candidate of value) {
      const resolved = resolveImportConditions(candidate, substitution, conditions, depth + 1);
      if (resolved !== null) return resolved;
    }
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  for (const [condition, branch] of Object.entries(value)) {
    if (!conditions.has(condition)) continue;
    const resolved = resolveImportConditions(branch, substitution, conditions, depth + 1);
    if (resolved !== null) return resolved;
  }
  return null;
}

/**
 * Match `specifier` against a package.json `imports` map (Node's
 * PACKAGE_IMPORTS_EXPORTS_RESOLVE): exact key first, then the single-`*`
 * pattern key with the longest matching prefix.
 */
function matchSubpathImports(
  imports: Record<string, unknown>,
  specifier: string,
  conditions: ReadonlySet<string>,
): string | null {
  if (Object.hasOwn(imports, specifier)) {
    const exact = resolveImportConditions(imports[specifier], "", conditions);
    if (exact !== null) return exact;
  }
  let bestPrefix = "";
  let bestSubstitution = "";
  let bestValue: unknown;
  for (const key of Object.keys(imports)) {
    const star = key.indexOf("*");
    if (star < 0 || key.indexOf("*", star + 1) >= 0) continue;
    const prefix = key.slice(0, star);
    const suffix = key.slice(star + 1);
    if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) continue;
    if (specifier.length < prefix.length + suffix.length) continue;
    if (bestValue !== undefined && prefix.length <= bestPrefix.length) continue;
    bestPrefix = prefix;
    bestSubstitution = specifier.slice(prefix.length, specifier.length - suffix.length);
    bestValue = imports[key];
  }
  return bestValue === undefined ? null : resolveImportConditions(bestValue, bestSubstitution, conditions);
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
