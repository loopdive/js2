// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Which of the installed Python packages a program can import. */

/** Reads each file by its path in the folder that `pip` or `uv` installs into, such as `click/core.py`. */
export type InstalledFiles = ReadonlyMap<string, () => Uint8Array>;

export interface UsedPackages {
  readonly names: readonly string[];
  readonly files: InstalledFiles;
  /** Parts in C that are built for the interpreter, by the name of their module. */
  readonly extensions: ReadonlyMap<string, Uint8Array>;
  /** Parts that are built for another Python or another machine. */
  readonly foreign: readonly string[];
}

const IMPORTS = /(?:^|[:;])[ \t]*(?:from[ \t]+(\w+)|import[ \t]+([\w., \t]+))/gm;
const COMPILED = /\.(?:so|pyd|dylib)$/;
/**
 * As CPython names what is built for it (`scripts/cpython-interpreter/extension.py`). The second name is for any version, and
 * the same on each machine.
 */
const EXTENSION = /\.(?:cpython-314-wasm32-wasi|abi3)\.so$/;
const WASM = [0x00, 0x61, 0x73, 0x6d];
const INFORMATION = /^[^/]+\.dist-info\//;

const decoder = new TextDecoder();

const topOf = (path: string): string => path.replace(/[./].*/s, "");

/** The first part of each name that the source imports anywhere, or that looks so in a text. */
export function importedTops(source: string): Set<string> {
  const names = [...source.matchAll(IMPORTS)].flatMap(([, from, list]) => (from ? [from] : list!.split(",")));
  return new Set(names.map((name) => name.trim().replace(/\W.*/s, "")).filter(Boolean));
}

/** The packages that `sources` import, and those that these import or require. A package is used as a whole. */
export function usedPackages(sources: readonly string[], installed: InstalledFiles): UsedPackages {
  const textOf = (path: string): string => decoder.decode(installed.get(path)!());
  const paths = [...installed.keys()].filter((path) => !path.includes("__pycache__/"));
  const filesOf = new Map<string, string[]>();
  for (const path of paths) {
    if (INFORMATION.test(path)) continue;
    const files = filesOf.get(topOf(path));
    if (files) files.push(path);
    else filesOf.set(topOf(path), [path]);
  }
  const distributions = distributionsOf(paths, textOf);
  const used = new Set<string>();
  const waiting = sources.flatMap((source) => [...importedTops(source)]);
  while (waiting.length) {
    const name = waiting.pop()!;
    const files = filesOf.get(name);
    if (!files || used.has(name)) continue;
    used.add(name);
    waiting.push(...files.filter((path) => path.endsWith(".py")).flatMap((path) => [...importedTops(textOf(path))]));
    // A package can also import by a name that it computes.
    const required = distributions.filter(({ tops }) => tops.has(name)).flatMap(({ requires }) => requires);
    waiting.push(...distributions.filter(({ id }) => required.includes(id)).flatMap(({ tops }) => [...tops]));
  }
  const folders = distributions
    .filter(({ tops }) => [...tops].some((top) => used.has(top)))
    .map(({ folder }) => folder);
  const information = paths.filter((path) => folders.some((folder) => path.startsWith(folder)));
  const files = [...used].flatMap((name) => filesOf.get(name)!);
  const included = [...files.filter((path) => !COMPILED.test(path)), ...information].sort();
  const compiled = files.filter((path) => COMPILED.test(path)).sort();
  const extensions = new Map(
    compiled
      .filter((path) => EXTENSION.test(path))
      .map((path) => [path, installed.get(path)!()] as const)
      .filter(([, data]) => WASM.every((byte, index) => data[index] === byte)),
  );
  return {
    names: [...used].sort(),
    files: new Map(included.map((path) => [path, installed.get(path)!])),
    extensions: new Map([...extensions].map(([path, data]) => [moduleNameOf(path), data])),
    foreign: compiled.filter((path) => !extensions.has(path)),
  };
}

/** `regex._regex` for `regex/_regex.cpython-314-wasm32-wasi.so`. */
const moduleNameOf = (path: string): string => path.replace(EXTENSION, "").replaceAll("/", ".");

interface Distribution {
  readonly id: string;
  /** Where `importlib.metadata` finds its information. */
  readonly folder: string;
  readonly tops: ReadonlySet<string>;
  /** The distributions that it always needs. */
  readonly requires: readonly string[];
}

/** Two spellings of one name, as in `Typing_Extensions` and `typing-extensions`, have the same. */
const idOf = (name: string): string => name.toLowerCase().replace(/[-_.]+/g, "-");

function distributionsOf(paths: readonly string[], textOf: (path: string) => string): Distribution[] {
  const present = new Set(paths);
  return paths
    .filter((path) => INFORMATION.test(path) && path.endsWith("/RECORD"))
    .map((path) => {
      const folder = path.slice(0, -"RECORD".length);
      const metadata = present.has(`${folder}METADATA`) ? textOf(`${folder}METADATA`) : "";
      const requires = [...metadata.matchAll(/^Requires-Dist: *([\w.-]+)(.*)$/gm)].filter(
        ([, , rest]) => !/\bextra\b/.test(rest!),
      );
      return {
        id: idOf(folder.slice(0, folder.lastIndexOf("-", folder.indexOf(".dist-info")))),
        folder,
        tops: new Set(textOf(path).split("\n").map(topOf).filter(Boolean)),
        requires: requires.map(([, name]) => idOf(name!)),
      };
    });
}
