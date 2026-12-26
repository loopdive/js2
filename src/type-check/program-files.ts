// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) The files of a program for the type check: the entry and the ES modules it imports, with the text that an
// editor holds of them. No file is rewritten, unlike for a compile, so that each place found is a place in the file. So
// CommonJS files stay out, and what an import gives of them is unknown.
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ProjectModuleResolutions } from "../checker/multi-file-paths.js";
import { ModuleResolver } from "../resolve.js";
import { keyedProjectGraph } from "../resolve/keyed-project-graph.js";
import { importSpecifier, parseModule } from "../resolve/module-specifiers.js";
import { ts } from "../ts-api.js";
import { DeclarationFinder, type Declarations, type PackageVersion } from "./declarations.js";

export interface SourceProgram {
  /** By a name that starts with `./` or `../`. */
  readonly files: Readonly<Record<string, string>>;
  readonly entry: string;
  readonly resolutions?: ProjectModuleResolutions;
  readonly declared?: Declared;
}

/** What TypeScript declarations tell. */
export interface Declared {
  /** Of what the entry exports. */
  readonly entry?: Declarations;
  /** Of the modules whose code is not among the files, by the name of the file that imports one and by the import. */
  readonly imports: Readonly<Record<string, Readonly<Record<string, Declarations>>>>;
}

export interface LoadedProgram {
  readonly program: SourceProgram;
  /** The path of each file on disk, with links resolved, by its name in the program. */
  readonly paths: ReadonlyMap<string, string>;
  /** The packages without declarations, which others may have written. */
  readonly undeclared: readonly PackageVersion[];
}

/** Their names. */
export const declarationsOf = ({ declared }: SourceProgram): string[] => {
  const all = [declared?.entry, ...Object.values(declared?.imports ?? {}).flatMap((each) => Object.values(each))];
  return [...new Set(all.flatMap((each) => each?.name ?? []))];
};

/** Imports beyond this size of a program are unknown: a check is there while somebody writes. */
const MAX_CHARACTERS = 1_000_000;

/**
 * `read` gives the text of a file, undefined where there is none; `cached` the folder with the declarations that were
 * fetched for a package.
 */
export function loadProgram(
  path: string,
  read: (path: string) => string | undefined,
  cached?: (of: PackageVersion) => string | undefined,
): LoadedProgram {
  const resolver = new ModuleResolver(dirname(path), { allowJs: true, target: "standalone" });
  const entry = resolver.canonicalize(path);
  const texts = new Map<string, string>();
  const seen = new Set<string>();
  const imports = new Map<string, Record<string, Declarations>>();
  const undeclared = new Map<string, PackageVersion>();
  const finder = new DeclarationFinder(read, cached);
  let size = 0;
  const declared = (found: Declarations | PackageVersion | undefined): Declarations | undefined => {
    if (!found || "module" in found) return found;
    undeclared.set(found.name, found);
    return undefined;
  };
  /** Adds the file after what it imports, as it runs. */
  const add = (file: string, text: string): void => {
    size += text.length;
    for (const statement of parseModule(file, text).statements) {
      const specifier = importSpecifier(statement);
      if (specifier === undefined) continue;
      const target = resolver.resolve(specifier, file, "esm-import");
      if (target !== null) addImported(target);
      if (target !== null && texts.has(target)) continue;
      const found = declared(finder.ofImport(specifier, file));
      if (found) imports.set(file, { ...imports.get(file), [specifier]: found });
    }
    texts.set(file, text);
  };
  const addImported = (file: string): void => {
    if (seen.has(file) || !isCode(file)) return;
    seen.add(file);
    const text = read(file);
    if (text !== undefined && size + text.length <= MAX_CHARACTERS && ts.isExternalModule(parseModule(file, text)))
      add(file, text);
  };
  const text = read(entry);
  if (text === undefined) throw new Error(`cannot read ${path}`);
  seen.add(entry);
  add(entry, text);
  const { files, fileKeys, projectResolutions } = keyedProjectGraph(texts, dirname(entry), resolver);
  return {
    program: {
      files,
      entry: fileKeys.get(entry)!,
      resolutions: projectResolutions,
      declared: {
        entry: declared(finder.ofFile(entry)),
        imports: Object.fromEntries([...imports].map(([file, found]) => [fileKeys.get(file)!, found])),
      },
    },
    paths: new Map([...fileKeys].map(([file, key]) => [key, file])),
    undeclared: [...undeclared.values()],
  };
}

/** Of a file on disk; undefined where there is none. */
export function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

const isCode = (file: string): boolean => /\.[cm]?[jt]sx?$/.test(file) && !/\.d\.[cm]?ts$/.test(file);
