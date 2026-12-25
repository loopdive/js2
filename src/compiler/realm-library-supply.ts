// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8373) Where a realm library's code comes from. This module alone reads `kind`: a source joins the program's graph
 * as one Module that startup runs first, and (#8759) a compiled library is what the program is emitted on.
 */
import type { MultiTypedAST } from "../checker/index.js";
import type { LiteralDynamicCodeText } from "../ir/eval/literal-dynamic-code.js";
import { ts } from "../ts-api.js";
import { type RealmLibrary, namesLibrary } from "../ir/realm-library/demand.js";
import { absentGlobals } from "../ir/realm-library/absent-globals.js";
import { markLibrarySource } from "../ir/realm-library/program-parts.js";
import type { CompiledLibrary } from "./program-library.js";

export interface SourceSupply {
  readonly library: RealmLibrary;
  readonly kind: "source";
  /** An ES Module's text, which defines the library's keys itself. */
  readonly text: string;
  /** (#9262) Statements that freeze the objects the library makes, which join its text where the build freezes. */
  readonly freeze?: string;
}

interface CompiledSupply {
  readonly library: RealmLibrary;
  readonly kind: "compiled";
  /** Asked for each program that names the library, and never for another. */
  readonly load: () => CompiledLibrary;
}

export type RealmLibrarySupply = SourceSupply | CompiledSupply;

/** What joins the program's graph, and what the program is emitted on. */
export interface DemandedLibraries {
  readonly sources: readonly SourceSupply[];
  readonly compiled?: CompiledLibrary;
}

/** The library's name in the graph, which no file system path and no dynamic-code source has. */
const libraryFileName = ({ name }: RealmLibrary): string => `<realm-library:${name}>.js`;

/** The libraries of `supplies` that a source of the program or a literal dynamic-code text of it names. */
export function demandedLibraries(
  supplies: readonly RealmLibrarySupply[],
  { checker, sourceFiles, entryFile }: MultiTypedAST,
  scriptGoal: boolean,
  dynamicCodeTexts: readonly Pick<LiteralDynamicCodeText, "text" | "isComposed">[],
): DemandedLibraries {
  const parsed = dynamicCodeTexts.map(({ text, isComposed }) => ({
    code: ts.createSourceFile("code.js", text, ts.ScriptTarget.Latest, true),
    isComposed,
  }));
  const absent = absentGlobals([...sourceFiles, ...parsed.map(({ code }) => code)]);
  const demanded = supplies.filter(({ library }) => {
    const texts = parsed.filter(({ isComposed }) => !(library.isLarge && isComposed)).map(({ code }) => code);
    return sourceFiles.some((source) =>
      namesLibrary(checker, source, source === entryFile ? texts : [], scriptGoal, library, absent),
    );
  });
  const sources = demanded.filter((supply) => supply.kind === "source");
  const [compiled, ...others] = demanded.filter((supply) => supply.kind === "compiled");
  if (compiled === undefined) return { sources };
  if (others.length || sources.length)
    throw new Error(`a program on the compiled realm library ${compiled.library.name} can have no other library`);
  return { sources, compiled: { ...compiled.load(), globals: compiled.library.globals } };
}

/** `files` with the libraries' sources, whose types are checked where they are written. */
export const withLibrarySources = (
  files: Record<string, string>,
  supplies: readonly SourceSupply[],
  freezeBuiltIns = false,
): Record<string, string> => ({
  ...files,
  ...Object.fromEntries(
    supplies.map(({ library, text, freeze = "" }) => [
      libraryFileName(library),
      `// @ts-nocheck\n${text}${freezeBuiltIns ? freeze : ""}`,
    ]),
  ),
});

/** Tell the front end which of `sources` are libraries'. */
export function markLibrarySources(sources: readonly ts.SourceFile[], supplies: readonly SourceSupply[]): void {
  for (const { library } of supplies) {
    const source = sources.find(({ fileName }) => fileName.endsWith(libraryFileName(library)));
    if (source === undefined)
      throw new Error(`the program's graph lacks the source of the realm library ${library.name}`);
    markLibrarySource(source, library);
  }
}
