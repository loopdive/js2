// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) The TypeScript declarations of a package: its own ones, or those that others wrote for it (`@types`).
import { basename, dirname, join, sep } from "node:path";
import type ts from "typescript";
import { ts as api } from "../ts-api.js";

export interface Declarations {
  /** From the name of its package on, where it belongs to one. */
  readonly name: string;
  readonly checker: ts.TypeChecker;
  readonly module: ts.Symbol;
}

/** A package without declarations. */
export interface PackageVersion {
  readonly name: string;
  readonly version: string;
  /** Where it is installed. */
  readonly folder: string;
}

type Read = (path: string) => string | undefined;

interface Manifest {
  readonly name?: string;
  readonly version?: string;
  readonly main?: unknown;
  readonly module?: unknown;
  readonly types?: unknown;
  readonly typings?: unknown;
  readonly exports?: unknown;
}

const OPTIONS: ts.CompilerOptions = {
  // The types of the language are known by name (`declared-values.ts`).
  noLib: true,
  types: [],
  module: api.ModuleKind.ESNext,
  moduleResolution: api.ModuleResolutionKind.Bundler,
};

const isDeclaration = (path: string): boolean => /\.d\.[cm]?ts$/.test(path);

export class DeclarationFinder {
  readonly #loaded = new Map<string, Declarations | undefined>();
  readonly #host: ts.CompilerHost;

  /** `cached` gives the folder with the declarations that were fetched for a package. */
  constructor(
    private readonly read: Read,
    private readonly cached: (of: PackageVersion) => string | undefined = () => undefined,
  ) {
    this.#host = {
      ...api.createCompilerHost(OPTIONS),
      fileExists: (path) => read(path) !== undefined,
      readFile: read,
      getSourceFile: (path, version) => {
        const text = read(path);
        return text === undefined ? undefined : api.createSourceFile(path, text, version, true);
      },
    };
  }

  /** Of what `specifier` names in `file`: they stand in for code that the check does not read. */
  ofImport(specifier: string, file: string): Declarations | PackageVersion | undefined {
    const path = this.#resolve(specifier, file);
    if (path) return this.#load(path);
    return /^[./#]/.test(specifier) ? undefined : this.#ofInstalled(specifier, file);
  }

  /** Of a file whose code is there: beside it, or those of the package that it is the entry of. */
  ofFile(file: string): Declarations | PackageVersion | undefined {
    const own = [file.replace(/\.([cm]?)js$/, ".d.$1ts"), file.replace(/\.[cm]?js$/, ".d.ts")];
    const beside = own.find((path) => path !== file && this.read(path) !== undefined);
    if (beside) return this.#load(beside);
    const found = this.#packageOf(dirname(file));
    if (!found) return undefined;
    const { folder, manifest } = found;
    const types = typesBeside(manifest, (path) => join(folder, path) === file);
    if (types) return this.#load(join(folder, types));
    const { name, version } = manifest;
    // The name of a package that is not installed from somewhere is nobody's business.
    if (types === undefined || !name || !version || !folder.endsWith(join("node_modules", name))) return undefined;
    return this.#ofOthers({ name, version, folder });
  }

  #ofInstalled(specifier: string, file: string): Declarations | PackageVersion | undefined {
    const [name] = /^(?:@[^/]+\/)?[^/]+/.exec(specifier) ?? [];
    if (!name) return undefined;
    for (let folder = dirname(file); ; folder = dirname(folder)) {
      const installed = join(folder, "node_modules", name);
      const { version } = this.#manifest(installed) ?? {};
      if (version) return this.#ofOthers({ name, version, folder: installed }, specifier.slice(name.length));
      if (folder === dirname(folder)) return undefined;
    }
  }

  /** `subpath`: what follows the name of the package in the import. */
  #ofOthers(of: PackageVersion, subpath = ""): Declarations | PackageVersion | undefined {
    const types = typesPackage(of.name);
    const find = (from: string): string | undefined => this.#resolve(types + subpath, join(from, "index.js"));
    const installed = find(of.folder);
    if (installed) return this.#load(installed);
    const folder = this.cached(of);
    if (folder === undefined) return of;
    const fetched = find(folder);
    return fetched ? this.#load(fetched) : undefined;
  }

  /** TypeScript also finds a package that has only code. */
  #resolve(specifier: string, file: string): string | undefined {
    const { resolvedModule } = api.resolveModuleName(specifier, file, OPTIONS, this.#host);
    return resolvedModule && isDeclaration(resolvedModule.resolvedFileName)
      ? resolvedModule.resolvedFileName
      : undefined;
  }

  #packageOf(folder: string): { readonly folder: string; readonly manifest: Manifest } | undefined {
    const manifest = this.#manifest(folder);
    // One without a name only tells what kind of modules the files around it are.
    if (manifest?.name) return { folder, manifest };
    const isTop = folder === dirname(folder) || basename(folder) === "node_modules";
    return isTop ? undefined : this.#packageOf(dirname(folder));
  }

  #manifest(folder: string): Manifest | undefined {
    try {
      return JSON.parse(this.read(folder + sep + "package.json") ?? "null") ?? undefined;
    } catch {
      return undefined;
    }
  }

  #load(path: string): Declarations | undefined {
    if (!this.#loaded.has(path)) {
      const program = api.createProgram({ rootNames: [path], options: OPTIONS, host: this.#host });
      const checker = program.getTypeChecker();
      const module = checker.getSymbolAtLocation(program.getSourceFile(path)!);
      this.#loaded.set(path, module && { name: path.split("/node_modules/").at(-1)!, checker, module });
    }
    return this.#loaded.get(path);
  }
}

/** `@types/node` for `node`, `@types/babel__core` for `@babel/core`. */
export const typesPackage = (name: string): string => `@types/${name.replace(/^@([^/]+)\//, "$1__")}`;

/** The types that a manifest gives for one of its entries: null where it gives none, undefined for any other file. */
function typesBeside(manifest: Manifest, isFile: (path: string) => boolean): string | null | undefined {
  const { main = "index.js", module, exports, types, typings } = manifest;
  const hasSubpaths = isObject(exports) && Object.keys(exports).some((key) => key.startsWith("."));
  const entries = hasSubpaths ? Object.values(exports) : [exports];
  for (const entry of entries) {
    const paths = pathsIn(entry);
    const own = paths.find(isDeclaration);
    if (own && paths.some(isFile)) return own;
  }
  const isMain = [main, module, hasSubpaths ? (exports as { "."?: unknown })["."] : exports]
    .flatMap(pathsIn)
    .some((path) => isFile(path) || isFile(`${path}.js`));
  if (!isMain) return undefined;
  return [types, typings].find((each) => typeof each === "string") ?? null;
}

const isObject = (value: unknown): value is object => typeof value === "object" && value !== null;

const pathsIn = (value: unknown): string[] =>
  typeof value === "string" ? [value] : isObject(value) ? Object.values(value).flatMap(pathsIn) : [];
