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
  namesGlobal,
  namesLibrary,
  type RealmLibrary,
} from "../ir/realm-library/demand.js";
import { absentGlobals } from "../ir/realm-library/absent-globals.js";
import type { EveryRealmLibrary } from "../ir/realm/realm-library-text.js";
import { markLibrarySource } from "../ir/realm-library/program-parts.js";
import { fnv1a64 } from "../shared/contracts/text-digest.js";
import { LEAVES_BUILT_INS } from "../stdlib/generated/library-facts.js";
import { filesOfProgram, isNodeLibraryFile } from "../shared/contracts/node-library-files.js";
import type { CompiledLibrary } from "./program-library.js";

export interface SourceSupply {
  readonly library: RealmLibrary;
  readonly kind: "source";
  /** The code of an ES Module, which defines the library's keys itself. */
  readonly text: string;
  /** The supplies whose keys the text names. */
  readonly uses?: readonly SourceSupply[];
  /** (#9753) The library for a program that makes realms, each of which has one (`withEveryRealmLibrary`). */
  readonly inEveryRealm?: () => Omit<EveryRealmLibrary, "name">;
  /** (#9262) What the library makes and none of its globals leads to, as expressions, for a build that freezes. */
  readonly inner?: readonly string[];
  /** (#10194) The supplies whose texts are joined to `text`. */
  readonly parts?: readonly SourceSupply[];
  /** Connect a source to other compiler-provided modules after all file names are known. */
  readonly link?: (files: Record<string, string>, name: string, sources: ReadonlyMap<string, string>) => void;
}

interface CompiledSupply {
  readonly library: RealmLibrary;
  readonly kind: "compiled";
  /** Asked for each program that names the library, and never for another. */
  readonly load: () => CompiledLibrary;
  /** (#9338, #9704) What it was compiled from, for a program that needs another library beside those it names. */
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
  {
    members = [],
    holder,
    isLarge,
    isNeededBy,
    ...more
  }: Partial<RealmLibrary> & Pick<SourceSupply, "uses" | "inner"> = {},
): SourceSupply => ({
  library: { name, globals, members, holder, isLarge, isNeededBy },
  kind: "source",
  text: `${text}export {};\n`,
  ...more,
});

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

/** The libraries of `supplies` that a source of the program or a literal dynamic-code text of it names, with those they use. */
export function demandedLibraries(
  supplies: readonly RealmLibrarySupply[],
  { checker, sourceFiles, entryFile }: MultiTypedAST,
  scriptGoal: boolean,
  dynamicCode: readonly ParsedDynamicCode[],
): DemandedLibraries {
  const codes = dynamicCode.map(({ code }) => code);
  const ownFiles = filesOfProgram(sourceFiles);
  const files = [...ownFiles, ...codes];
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
    return (
      sourceFiles.some((source) => {
        const use = isNodeLibraryFile(source.fileName) ? nodesGlobalObject : globalObject;
        return namesLibrary(checker, source, source === entryFile ? texts : [], scriptGoal, library, use);
      }) &&
      (library.holder === undefined || namesGlobal(checker, ownFiles, texts, library.holder))
    );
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
  const asSources = texts.every((supply) => supply !== undefined)
    ? [...new Set(texts.flat().flatMap(withUses))]
    : undefined;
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

/** Before each library's text in its source. */
const UNCHECKED = "// @ts-nocheck\n";

/** `files` with the libraries' sources, whose types are checked where they are written. */
export function withLibrarySources(
  files: Record<string, string>,
  supplies: readonly SourceSupply[],
  freezeBuiltIns = false,
): Record<string, string> {
  const texts = supplies.map(
    ({ text, inner }) => `${UNCHECKED}${text}${freezeBuiltIns && inner?.length ? freezing(inner) : ""}`,
  );
  if (freezeBuiltIns && supplies.length > 0) {
    // One library may add to what another made, so the globals are frozen after the last one.
    texts.push(
      texts.pop()! + freezing(supplies.flatMap(({ library }) => library.globals.map((name) => `globalThis.${name}`))),
    );
  }
  const joined = { ...files };
  const names = new Map<string, string>();
  supplies.forEach(({ library }, place) => {
    const name = libraryFileName(library, place);
    names.set(library.name, name);
    joined[name] = texts[place]!;
  });
  for (const { library, link } of supplies) link?.(joined, names.get(library.name)!, names);
  return joined;
}

/** (#10137) Whether it is stored of the text, or of each of its parts, that it leaves the realm's built-ins alone. */
export const isProven = ({ text, parts }: SourceSupply): boolean =>
  (parts?.map((part) => part.text) ?? [text]).every((each) => LEAVES_BUILT_INS.has(fnv1a64(each)));

/**
 * Tells the front end that `source` is a library's, if it is one, before anything asks what the program's types are.
 * (#10137) What is proven of a library's text does not hold where more follows, as in a build that freezes.
 */
export function markSuppliedSource(source: ts.SourceFile, supplies: readonly SourceSupply[]): void {
  const supply = supplies.find(({ library }, place) => source.fileName.endsWith(libraryFileName(library, place)));
  if (supply === undefined) return;
  const leavesBuiltIns = source.text === UNCHECKED + supply.text && isProven(supply);
  markLibrarySource(source, { ...supply.library, leavesBuiltIns });
}

/** TypeScript's "Cannot find name", without and with the advice to change the target library, and "Cannot find namespace". */
const MISSING_GLOBALS: readonly number[] = [2304, 2584, 2503];
/** "Property 'x' does not exist on type", and with a suggestion. */
const MISSING_MEMBERS: readonly number[] = [2339, 2551];

/** The name that `diagnostic` misses, where its code is one of `codes`. */
const missedName = (codes: readonly number[], { code, file, start = 0, length = 0 }: ts.Diagnostic) =>
  codes.includes(code) ? file?.text.slice(start, start + length) : undefined;

/** (#9157) Whether `diagnostic` misses what a library of the program defines: its types do not tell. */
export function missesLibraryName(supplies: readonly RealmLibrarySupply[], diagnostic: ts.Diagnostic): boolean {
  const global = missedName(MISSING_GLOBALS, diagnostic);
  const member = missedName(MISSING_MEMBERS, diagnostic);
  const isOf = (holder = ""): boolean => diagnostic.file!.text.slice(0, diagnostic.start).endsWith(`${holder}.`);
  return supplies.some(
    ({ library: { globals, members, holder } }) =>
      (global !== undefined && globals.includes(global)) ||
      (member !== undefined && members.includes(member) && isOf(holder)),
  );
}

export const missesCompiledGlobal = ({ globals = [] }: CompiledLibrary, diagnostic: ts.Diagnostic): boolean => {
  const name = missedName(MISSING_GLOBALS, diagnostic);
  return name !== undefined && globals.includes(name);
};
