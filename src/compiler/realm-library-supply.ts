// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8373) Where a realm library's code comes from. This module alone reads `kind`: a source joins the program's graph
 * as one Module that startup runs first.
 */
import type { MultiTypedAST } from "../checker/index.js";
import { ts } from "../ts-api.js";
import { type RealmLibrary, namesLibrary } from "../ir/realm-library/demand.js";
import { markLibrarySource } from "../ir/realm-library/program-parts.js";

export interface RealmLibrarySupply {
  readonly library: RealmLibrary;
  readonly kind: "source";
  /** An ES Module's text, which defines the library's keys itself. */
  readonly text: string;
}

/** The library's name in the graph, which no file system path and no dynamic-code source has. */
const libraryFileName = ({ name }: RealmLibrary): string => `<realm-library:${name}>.js`;

/** The supplies whose library a source of the program or a literal dynamic-code text of it names. */
export function demandedLibraries(
  supplies: readonly RealmLibrarySupply[],
  { checker, sourceFiles, entryFile }: MultiTypedAST,
  scriptGoal: boolean,
  dynamicCodeTexts: readonly string[],
): readonly RealmLibrarySupply[] {
  const texts = dynamicCodeTexts.map((text) => ts.createSourceFile("code.js", text, ts.ScriptTarget.Latest, true));
  return supplies.filter(({ library }) =>
    sourceFiles.some((source) => namesLibrary(checker, source, source === entryFile ? texts : [], scriptGoal, library)),
  );
}

/** `files` with the libraries' sources, whose types are checked where they are written. */
export const withLibrarySources = (
  files: Record<string, string>,
  supplies: readonly RealmLibrarySupply[],
): Record<string, string> => ({
  ...files,
  ...Object.fromEntries(supplies.map(({ library, text }) => [libraryFileName(library), `// @ts-nocheck\n${text}`])),
});

/** Tell the front end which of `sources` are libraries'. */
export function markLibrarySources(sources: readonly ts.SourceFile[], supplies: readonly RealmLibrarySupply[]): void {
  for (const { library } of supplies) {
    const source = sources.find(({ fileName }) => fileName.endsWith(libraryFileName(library)));
    if (source === undefined)
      throw new Error(`the program's graph lacks the source of the realm library ${library.name}`);
    markLibrarySource(source, library);
  }
}

/** TypeScript's "Cannot find name", without and with the advice to change the target library. */
const MISSING_NAMES: readonly number[] = [2304, 2584];

/** (#9157) Whether `diagnostic` misses a global that a library of the program defines: its types do not tell. */
export const missesLibraryGlobal = (
  supplies: readonly RealmLibrarySupply[],
  { code, file, start = 0, length = 0 }: ts.Diagnostic,
): boolean => {
  if (file === undefined || !MISSING_NAMES.includes(code)) return false;
  const name = file.text.slice(start, start + length);
  return supplies.some(({ library }) => library.globals.includes(name));
};
