// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9847) The `browser` field of package.json, by which a package names other files for a page than for Node. It is the
 * bundlers' convention: https://github.com/defunctzombie/package-browser-field-spec
 */
import * as path from "path";

/** A package.json, whose members may have any type. */
export interface BrowserManifest {
  readonly name?: unknown;
  readonly main?: unknown;
  readonly module?: unknown;
  readonly exports?: unknown;
  readonly browser?: unknown;
}

export interface BrowserScope {
  readonly directory: string;
  readonly manifest: BrowserManifest | null;
}

interface Replacements {
  readonly directory: string;
  /** What stands for a module or for a file, whose key starts with `./`. False stands for a module without anything. */
  readonly byKey: ReadonlyMap<string, string | false>;
}

const EMPTY = "__empty_for_browser.cjs";

/** Whether `filePath` stands for a module that a package leaves out on a page. Its text is empty. */
export const isLeftOut = (filePath: string): boolean => path.basename(filePath) === EMPTY;

/** The keys under which a package may name the file `./name.js`. */
const keysOf = (file: string): readonly string[] => [
  file,
  file.replace(/\.(?:js|json)$/, ""),
  file.replace(/\/index\.js$/, ""),
];

const relativeKey = (file: string): string => `./${path.posix.normalize(file.replaceAll(path.sep, "/"))}`;

/** A field that is a text stands for the package's main file, unless `exports` names that. */
function mainReplacement({ main, module, exports, browser }: BrowserManifest): [string, string][] {
  if (typeof browser !== "string" || exports !== undefined) return [];
  const mains = [typeof main === "string" ? main : "index.js", module].filter((file) => typeof file === "string");
  return mains.map((file) => [relativeKey(file), browser.startsWith(".") ? browser : `./${browser}`]);
}

function replacementsOf({ directory, manifest }: BrowserScope): Replacements | undefined {
  const { browser } = manifest ?? {};
  if (!manifest || !browser) return undefined;
  const entries = typeof browser === "object" ? Object.entries(browser) : mainReplacement(manifest);
  const byKey = new Map(
    entries
      .filter(([, target]) => typeof target === "string" || target === false)
      .map(([key, target]) => [/^\.{1,2}\//.test(key) ? relativeKey(key) : key, target]),
  );
  return { directory, byKey };
}

export class BrowserFiles {
  private readonly known = new Map<string, Replacements | undefined>();

  /** `scopeOf`: the nearest package.json at or above a file. */
  constructor(private readonly scopeOf: (filePath: string) => BrowserScope | null) {}

  /** The file for `specifier` in `importer`, where `resolve` finds the one of a specifier or of an absolute path. */
  resolve(specifier: string, importer: string, resolve: (specifier: string) => string | null): string | null {
    const own = this.replacements(importer);
    const module = own?.byKey.get(specifier);
    if (module !== undefined) return this.target(own!, module, resolve);
    const filePath = resolve(specifier);
    const ofFile = filePath === null ? undefined : this.replacements(filePath);
    if (!ofFile) return filePath;
    const key = relativeKey(path.relative(ofFile.directory, filePath!));
    const found = keysOf(key).find((candidate) => ofFile.byKey.has(candidate));
    return found === undefined ? filePath : this.target(ofFile, ofFile.byKey.get(found)!, resolve);
  }

  private target(
    { directory }: Replacements,
    target: string | false,
    resolve: (specifier: string) => string | null,
  ): string | null {
    if (target === false) return path.join(directory, EMPTY);
    return resolve(target.startsWith(".") ? path.resolve(directory, target) : target);
  }

  private replacements(filePath: string): Replacements | undefined {
    const directory = path.dirname(filePath);
    if (!this.known.has(directory)) this.known.set(directory, this.find(filePath));
    return this.known.get(directory);
  }

  /** A package.json without a name, as beside the files of one format, only says how Node loads those. */
  private find(filePath: string): Replacements | undefined {
    const scope = this.scopeOf(filePath);
    if (!scope) return undefined;
    const isInner = scope.manifest?.name === undefined && scope.manifest?.browser === undefined;
    return isInner && path.dirname(scope.directory) !== scope.directory
      ? this.find(scope.directory)
      : replacementsOf(scope);
  }
}
