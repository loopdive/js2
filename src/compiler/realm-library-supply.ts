// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8373) Where a realm library's code comes from. This module alone reads `kind`: a source joins the program's graph
 * as one Module that startup runs first, and (#8759) a compiled library is what the program is emitted on.
 */
import type { MultiTypedAST } from "../checker/index.js";
import type { LiteralDynamicCodeText } from "../ir/eval/literal-dynamic-code.js";
import { ts } from "../ts-api.js";
import {
  type GlobalObjectUse,
  holdsGlobalObjectIn,
  namesLibrary,
  type RealmLibrary,
} from "../ir/realm-library/demand.js";
import { absentGlobals } from "../ir/realm-library/absent-globals.js";
import { markLibrarySource } from "../ir/realm-library/program-parts.js";
import { isNodeLibraryFile } from "../node-library/shipped-modules.js";
import type { CompiledLibrary } from "./program-library.js";

export interface SourceSupply {
  readonly library: RealmLibrary;
  readonly kind: "source";
  /** The code of an ES Module, which defines the library's keys itself. */
  readonly text: string;
  /** The supplies whose keys the text names. */
  readonly uses?: readonly SourceSupply[];
}

interface CompiledSupply {
  readonly library: RealmLibrary;
  readonly kind: "compiled";
  /** Asked for each program that names the library, and never for another. */
  readonly load: () => CompiledLibrary;
  /** (#9338) The text it was compiled from, for a program that needs another library beside it. */
  readonly text?: string;
}

export type RealmLibrarySupply = SourceSupply | CompiledSupply;

/** What joins the program's graph, and what the program is emitted on. */
export interface DemandedLibraries {
  readonly sources: readonly SourceSupply[];
  readonly compiled?: CompiledLibrary & Pick<RealmLibrary, "globals">;
  /** (#9338) The same libraries as text, where `compiled` has one. */
  readonly asSources?: readonly SourceSupply[];
}

/** The supply of a library whose code `text` defines `globals`, or adds `members` to objects of the realm. */
export const librarySupply = (
  name: string,
  text: string,
  globals: readonly string[],
  { members = [], uses = [] }: { members?: readonly string[]; uses?: readonly SourceSupply[] } = {},
): SourceSupply => ({ library: { name, globals, members }, kind: "source", text: `${text}export {};\n`, uses });

/** `supply` after everything it uses. */
export const withUses = (supply: SourceSupply): readonly SourceSupply[] => [
  ...(supply.uses ?? []).flatMap(withUses),
  supply,
];

/** The library's name in the graph, which no file system path and no dynamic-code source has. */
const libraryFileName = ({ name }: RealmLibrary): string => `<realm-library:${name}>.js`;

/** A literal dynamic-code text of a program, parsed to look for the names of libraries. */
export interface ParsedDynamicCode extends Pick<LiteralDynamicCodeText, "isComposed"> {
  readonly code: ts.SourceFile;
}

export const parsedDynamicCode = (
  texts: readonly Pick<LiteralDynamicCodeText, "text" | "isComposed">[],
): readonly ParsedDynamicCode[] =>
  texts.map(({ text, isComposed }) => ({
    code: ts.createSourceFile("code.js", text, ts.ScriptTarget.Latest, true),
    isComposed,
  }));

/** A supply as text, where it has one. */
const sourceOf = (supply: RealmLibrarySupply): SourceSupply[] => {
  if (supply.kind === "source") return [supply];
  const { library, text } = supply;
  return text === undefined ? [] : [{ library, kind: "source", text }];
};

/** The libraries of `supplies` that a source of the program or a literal dynamic-code text of it names, with those they use. */
export function demandedLibraries(
  supplies: readonly RealmLibrarySupply[],
  { checker, sourceFiles, entryFile }: MultiTypedAST,
  scriptGoal: boolean,
  dynamicCode: readonly ParsedDynamicCode[],
): DemandedLibraries {
  const codes = dynamicCode.map(({ code }) => code);
  const files = [
    ...sourceFiles.filter(({ fileName, isDeclarationFile }) => !isDeclarationFile && !isNodeLibraryFile(fileName)),
    ...codes,
  ];
  let isHeld: boolean | undefined;
  const globalObject: GlobalObjectUse = {
    absent: absentGlobals([...sourceFiles, ...codes]),
    isHeld: () => (isHeld ??= holdsGlobalObjectIn(files)),
  };
  // Node's library reads the globals it needs by their names: `'AbortSignal'` in it is part of an error's text.
  const nodesGlobalObject: GlobalObjectUse = { ...globalObject, isHeld: () => false };
  const named = supplies.filter(({ library }) => {
    const texts = dynamicCode.filter(({ isComposed }) => !(library.isLarge && isComposed)).map(({ code }) => code);
    return sourceFiles.some((source) => {
      const use = isNodeLibraryFile(source.fileName) ? nodesGlobalObject : globalObject;
      return namesLibrary(checker, source, source === entryFile ? texts : [], scriptGoal, library, use);
    });
  });
  const used = new Set<RealmLibrarySupply>(
    named.flatMap<RealmLibrarySupply>((supply) => (supply.kind === "source" ? withUses(supply) : [supply])),
  );
  const compiledOnes = [...used].filter((supply) => supply.kind === "compiled");
  const isHeldBy = (whole: RealmLibrary, { globals, members }: RealmLibrary): boolean =>
    globals.every((name) => whole.globals.includes(name)) && members.every((name) => whole.members.includes(name));
  // (#9294) A compiled library can hold others.
  const isInCompiled = (supply: RealmLibrarySupply): boolean =>
    supply.kind === "source" && compiledOnes.some(({ library }) => isHeldBy(library, supply.library));
  const demanded = supplies.filter((supply) => used.has(supply) && !isInCompiled(supply));
  const sources = demanded.filter((supply) => supply.kind === "source");
  const [compiled, ...others] = compiledOnes;
  if (compiled === undefined) return { sources };
  const allSources = demanded.flatMap(sourceOf);
  const asSources = allSources.length === demanded.length ? allSources : undefined;
  if (others.length || sources.length) {
    if (asSources) return { sources: asSources };
    throw new Error(`a program on the compiled realm library ${compiled.library.name} can have no other library`);
  }
  return { sources, compiled: { ...compiled.load(), globals: compiled.library.globals }, asSources };
}

/** `files` with the libraries' sources, whose types are checked where they are written. */
export const withLibrarySources = (
  files: Record<string, string>,
  supplies: readonly SourceSupply[],
): Record<string, string> => ({
  ...files,
  ...Object.fromEntries(supplies.map(({ library, text }) => [libraryFileName(library), `// @ts-nocheck\n${text}`])),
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

/** TypeScript's "Cannot find name", without and with the advice to change the target library. */
const MISSING_NAMES: readonly number[] = [2304, 2584];

/** (#9157) Whether `diagnostic` misses one of `globals`, which a library of the program defines: its types do not tell. */
export const missesLibraryGlobal = (
  globals: ReadonlySet<string>,
  { code, file, start = 0, length = 0 }: ts.Diagnostic,
): boolean => {
  if (file === undefined || !MISSING_NAMES.includes(code)) return false;
  return globals.has(file.text.slice(start, start + length));
};
