// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8373) Where a realm library's code comes from. This module alone reads `kind`: a source joins the program's graph
 * as one Module that startup runs first.
 */
import type { MultiTypedAST } from "../checker/index.js";
import type { ts } from "../ts-api.js";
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

/** The supplies whose library `entry` or a literal dynamic-code text of it names. */
export function demandedLibraries(
  supplies: readonly RealmLibrarySupply[],
  { checker, entryFile }: MultiTypedAST,
  scriptGoal: boolean,
  dynamicCodeTexts: readonly string[],
): readonly RealmLibrarySupply[] {
  return supplies.filter(
    ({ library }) =>
      namesLibrary(checker, entryFile, scriptGoal, library) ||
      [...library.globals, ...library.members].some((key) => dynamicCodeTexts.some((text) => text.includes(key))),
  );
}

/** `files` with the libraries' sources. */
export const withLibrarySources = (
  files: Record<string, string>,
  supplies: readonly RealmLibrarySupply[],
): Record<string, string> => ({
  ...files,
  ...Object.fromEntries(supplies.map(({ library, text }) => [libraryFileName(library), text])),
});

/** Tell the front end which of `sources` are libraries'. */
export function markLibrarySources(
  sources: readonly ts.SourceFile[],
  supplies: readonly RealmLibrarySupply[] | undefined,
): void {
  for (const { library } of supplies ?? []) {
    const source = sources.find(({ fileName }) => fileName.endsWith(libraryFileName(library)));
    if (source) markLibrarySource(source, library);
  }
}
