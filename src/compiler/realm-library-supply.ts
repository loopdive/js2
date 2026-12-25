// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8373) Where a realm library's code comes from. This module alone reads `kind`: a source joins the program's graph
 * as one Module that startup runs first.
 */
import type { MultiTypedAST } from "../checker/index.js";
import type { LiteralDynamicCodeText } from "../ir/eval/literal-dynamic-code.js";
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
  dynamicCodeTexts: readonly Pick<LiteralDynamicCodeText, "text" | "isComposed">[],
): readonly RealmLibrarySupply[] {
  const parsed = dynamicCodeTexts.map(({ text, isComposed }) => ({
    code: ts.createSourceFile("code.js", text, ts.ScriptTarget.Latest, true),
    isComposed,
  }));
  return supplies.filter(({ library }) => {
    const texts = parsed.filter(({ isComposed }) => !(library.isLarge && isComposed)).map(({ code }) => code);
    return sourceFiles.some((source) =>
      namesLibrary(checker, source, source === entryFile ? texts : [], scriptGoal, library),
    );
  });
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
