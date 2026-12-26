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
  /** (#9262) What the library makes and none of its globals leads to, as expressions, for a build that freezes. */
  readonly inner?: readonly string[];
}

interface CompiledSupply {
  readonly library: RealmLibrary;
  readonly kind: "compiled";
  /** Asked for each program that names the library, and never for another. */
  readonly load: () => CompiledLibrary;
  /**
   * (#9338, #9704) The libraries it was compiled from, for a program that needs another one beside those it names. One that
   * is the compiler's own (`intl-library.ts`) is not in the list: the compiler adds it.
   */
  readonly sources?: readonly SourceSupply[];
}

export type RealmLibrarySupply = SourceSupply | CompiledSupply;

/** What joins the program's graph, and what the program is emitted on. */
export interface DemandedLibraries {
  readonly sources: readonly SourceSupply[];
  readonly compiled?: CompiledLibrary;
  /** (#9338) The same libraries as text, where `compiled` has one. */
  readonly asSources?: readonly SourceSupply[];
}

/** The supply of a library whose code `text` defines `globals`, or adds `members` to objects of the realm. */
export const librarySupply = (
  name: string,
  text: string,
  globals: readonly string[],
  { members = [], ...more }: { members?: readonly string[] } & Pick<SourceSupply, "uses" | "inner"> = {},
): SourceSupply => ({ library: { name, globals, members }, kind: "source", text: `${text}export {};\n`, ...more });

/** `supply` after everything it uses. */
export const withUses = (supply: SourceSupply): readonly SourceSupply[] => [
  ...(supply.uses ?? []).flatMap(withUses),
  supply,
];

/**
 * The library's name in the graph, which no file system path and no dynamic-code source has. Startup runs sources that
 * nothing imports by name, so the name begins with the library's place: one that reads another's global is after it.
 */
const libraryFileName = ({ name }: RealmLibrary, place: number): string =>
  `<realm-library:${String(place).padStart(2, "0")}:${name}>.js`;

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

/** (#9704) `supply` with the compiler's `own` library among its sources, where it was compiled from that one too. */
export const withOwnSource = (supply: RealmLibrarySupply, own: SourceSupply): RealmLibrarySupply =>
  supply.kind === "compiled" &&
  supply.sources &&
  own.library.globals.every((name) => supply.library.globals.includes(name))
    ? { ...supply, sources: [...supply.sources, own] }
    : supply;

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
  const isNamed = (supply: RealmLibrarySupply): boolean => {
    if (supply.kind === "compiled" && supply.sources) return supply.sources.some(isNamed);
    const { library } = supply;
    const texts = dynamicCode.filter(({ isComposed }) => !(library.isLarge && isComposed)).map(({ code }) => code);
    return sourceFiles.some((source) => {
      const use = isNodeLibraryFile(source.fileName) ? nodesGlobalObject : globalObject;
      return namesLibrary(checker, source, source === entryFile ? texts : [], scriptGoal, library, use);
    });
  };
  const named = supplies.filter(isNamed);
  const used = new Set<RealmLibrarySupply>(
    named.flatMap<RealmLibrarySupply>((supply) => (supply.kind === "source" ? withUses(supply) : [supply])),
  );
  const demanded = supplies.filter((supply) => used.has(supply));
  const sources = demanded.filter((supply) => supply.kind === "source");
  const [compiled, ...others] = demanded.filter((supply) => supply.kind === "compiled");
  if (compiled === undefined) return { sources };
  const texts = demanded.map((supply) => (supply.kind === "source" ? [supply] : supply.sources?.filter(isNamed)));
  const asSources = texts.every((supply) => supply !== undefined) ? texts.flat() : undefined;
  if (others.length || sources.length) {
    if (asSources) return { sources: asSources };
    throw new Error(`a program on the compiled realm library ${compiled.library.name} can have no other library`);
  }
  return { sources, compiled: { ...compiled.load(), globals: compiled.library.globals }, asSources };
}

/**
 * (#9262) Freezes `values`, expressions, with all that their properties and those of their prototypes lead to. The
 * prototypes that the realm made are left to the realm, which freezes them when the libraries have run.
 */
const freezing = (values: readonly string[]): string => `{
  const ofRealm = [Object.prototype, Function.prototype, Error.prototype, Error];
  const freeze = (made) => {
    if ((typeof made !== "object" && typeof made !== "function") || made === null) return;
    if (Object.isFrozen(made) || ofRealm.includes(made)) return;
    Object.freeze(made);
    for (const key of Reflect.ownKeys(made)) {
      const { value, get, set } = Object.getOwnPropertyDescriptor(made, key);
      [value, get, set].forEach(freeze);
    }
    freeze(Object.getPrototypeOf(made));
  };
  [${values.join(", ")}].forEach(freeze);
}
`;

/** `files` with the libraries' sources, whose types are checked where they are written. */
export function withLibrarySources(
  files: Record<string, string>,
  supplies: readonly SourceSupply[],
  freezeBuiltIns = false,
): Record<string, string> {
  const texts = supplies.map(
    ({ text, inner }) => `// @ts-nocheck\n${text}${freezeBuiltIns && inner?.length ? freezing(inner) : ""}`,
  );
  if (freezeBuiltIns && supplies.length > 0) {
    // One library may add to what another made, so the globals are frozen after the last one.
    texts.push(
      texts.pop()! + freezing(supplies.flatMap(({ library }) => library.globals.map((name) => `globalThis.${name}`))),
    );
  }
  return {
    ...files,
    ...Object.fromEntries(supplies.map(({ library }, place) => [libraryFileName(library, place), texts[place]!])),
  };
}

/** Tell the front end which of `sources` are libraries'. */
export function markLibrarySources(sources: readonly ts.SourceFile[], supplies: readonly SourceSupply[]): void {
  for (const [place, { library }] of supplies.entries()) {
    const source = sources.find(({ fileName }) => fileName.endsWith(libraryFileName(library, place)));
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
