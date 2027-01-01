// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8373) The sources of a program that are a realm library's: a built-in written in JavaScript, one Module that startup
 * runs before the program. It is analysed as a program of its own, as it is where it was compiled before the program
 * (#8374): what the program does to a built-in changes nothing in the library, and the library's names and definitions
 * are no facts about the program's code.
 */
import { anyNode } from "../../shared/identifier-positions.js";
import { ts } from "../../ts-api.js";
import {
  markRunsAfterUnseenCode,
  sourceMayReachScriptBinding,
  sourceNamesMember,
} from "../../shared/intrinsic-prototype-writes.js";
import { REALM_CODE_FILE } from "../../shared/contracts/realm-code-file.js";
import { isValueBridgeFile } from "../../shared/contracts/value-bridge-abi.js";
import type { RealmLibrary } from "./demand.js";

const librarySources = new WeakMap<ts.SourceFile, RealmLibrary>();

/** What a program is told of the compiled library that it runs on. Without the proof, it may have changed any built-in. */
type CompiledAhead = Partial<Pick<RealmLibrary, "globals" | "leavesBuiltIns">>;

const compiledLibraries = new WeakMap<ts.SourceFile, CompiledAhead>();
const builtinSources = new WeakSet<ts.SourceFile>();

/**
 * (#8635) `source` runs on a compiled library. Whether that may have changed a built-in is a mark of its own, because its
 * readers in `src/shared` and `src/frontend` cannot ask the IR.
 */
export function markOnCompiledLibrary(source: ts.SourceFile, library: CompiledAhead): void {
  compiledLibraries.set(source, library);
  if (!library.leavesBuiltIns) markRunsAfterUnseenCode(source);
}

/** Whether `source` runs on a compiled library. */
export const isOnCompiledLibrary = (source: ts.SourceFile): boolean => compiledLibraries.has(source);

/** Whether a library runs with the program of `sources`, compiled with it or before it. */
export const runsWithLibrary = (sources: readonly ts.SourceFile[]): boolean =>
  sources.some((source) => isLibrarySource(source) || isOnCompiledLibrary(source));

/** (#10806) Whether `source` runs on a compiled library that leaves the built-ins as they are. */
export const isOnProvenLibrary = (source: ts.SourceFile): boolean =>
  compiledLibraries.get(source)?.leavesBuiltIns === true;

const replacedGlobals = new WeakMap<ts.SourceFile, readonly string[]>();

/** (#10129) `source` belongs to a part of a program that may replace the built-in globals `names`, in whichever part. */
export const markReplacedGlobals = (source: ts.SourceFile, names: readonly string[]): void =>
  void replacedGlobals.set(source, names);

/** The built-in globals that code in other parts of the program of `source` may replace. */
export const globalsReplacedAround = (source: ts.SourceFile): readonly string[] => replacedGlobals.get(source) ?? [];

const startupGoesOn = new WeakSet<ts.SourceFile>();

/** (#10129) `source` belongs to a part of a program behind which another part starts, so the queued jobs wait for that. */
export const markStartupGoesOn = (source: ts.SourceFile): void => void startupGoesOn.add(source);

/** Whether no code starts behind that of `source` and those before it, if it is the last of its compile. */
export const endsProgramStartup = (source: ts.SourceFile): boolean => !startupGoesOn.has(source);

/** (#8759) `source` is compiled as a library whose functions are built-ins to every program. */
export const markBuiltinSource = (source: ts.SourceFile): void => void builtinSources.add(source);

/** Whether `source` is compiled without the programs that will run on it. */
export const isCompiledAhead = (source: ts.SourceFile): boolean => builtinSources.has(source);

/**
 * Whether the functions of `source` are built-ins to the program: a library's, or (#10252) the bridge's, which stand for
 * the page and the host.
 */
export const holdsBuiltins = (source: ts.SourceFile): boolean =>
  isCompiledAhead(source) || isLibrarySource(source) || isValueBridgeFile(source.fileName);

/** Every question below answers `source` as `library`'s from here on. */
export function markLibrarySource(source: ts.SourceFile, library: RealmLibrary): void {
  librarySources.set(source, library);
}

export const isLibrarySource = (source: ts.SourceFile): boolean => librarySources.has(source);

/** (#10137) Whether `source` is a library's with that proof. */
export const leavesBuiltIns = (source: ts.SourceFile): boolean => librarySources.get(source)?.leavesBuiltIns === true;

/** The names the libraries among `sources` define on the global object before the program runs. */
export const libraryGlobals = (sources: readonly ts.SourceFile[]): readonly string[] => [
  ...new Set(
    sources.flatMap((source) => librarySources.get(source)?.globals ?? compiledLibraries.get(source)?.globals ?? []),
  ),
];

/**
 * Whether `console.log` of the program of `sources` is that of a library, which shows objects. Each compiled library with
 * the proof has it.
 */
export const libraryBringsConsole = (sources: Iterable<ts.SourceFile>): boolean =>
  [...sources].some((source) => {
    const library = librarySources.get(source);
    return isOnProvenLibrary(source) || (library?.holder === "console" && library.members.includes("log"));
  });

/** (#9315) Whether a library among `sources` freezes the realm's built-ins. */
export const libraryFreezesBuiltIns = (sources: readonly ts.SourceFile[]): boolean =>
  sources.some((source) => librarySources.get(source)?.freezesBuiltIns === true);

/** Whether `source` is analysed apart from the program's own. */
export const standsApart = (source: ts.SourceFile): boolean => isLibrarySource(source) || isRealmCodeFile(source);

type Sources = readonly ts.SourceFile[];

/**
 * Whether one of `sources` may reach a script's binding `name` as a property of the global object, or by code nobody sees.
 * (#10137) A library with a stored proof takes only what it names.
 */
export const mayReachScriptBinding = (sources: Sources, name: string): boolean =>
  sources.some((source) =>
    leavesBuiltIns(source) ? sourceNamesMember(source, name) : sourceMayReachScriptBinding(source, name),
  );

const partsOf = new WeakMap<Sources, readonly Sources[]>();

/**
 * (#10175) Whether `source` is the Script beside a program's modules with the code for other realms. It is sloppy code,
 * runs before the modules to give their realm its libraries, and sees none of their names: a part of its own.
 */
export const isRealmCodeFile = ({ fileName }: ts.SourceFile): boolean => fileName === REALM_CODE_FILE;

/**
 * `sources` by who analyses them together: the program's own first, then each library's and the code for other realms.
 * One list per part.
 */
export function programParts(sources: Sources): readonly [Sources, ...Sources[]] {
  let parts = partsOf.get(sources);
  if (parts === undefined) {
    const apart = sources.filter(standsApart);
    const own = apart.length ? sources.filter((source) => !standsApart(source)) : sources;
    partsOf.set(sources, (parts = [own, ...apart.map((source) => [source])]));
  }
  return parts as readonly [Sources, ...Sources[]];
}

/** The program's own sources. */
export const ownSources = (sources: Sources): Sources => programParts(sources)[0];

/**
 * Whether a `try` in `sources` can catch something. The runtime has handlers, too, around the body of an async function
 * for one: a program with only those keeps the whole depth that the engine has.
 */
export const tries = (sources: Sources): boolean => sources.some((source) => anyNode(source, ts.isTryStatement));

/** The part of `sources` that `node` belongs to. */
export function partOf(sources: Sources, node: ts.Node): Sources {
  const [own, ...apart] = programParts(sources);
  if (apart.length === 0) return own;
  const file = node.getSourceFile();
  return apart.find((part) => part.includes(file)) ?? own;
}

/** `answer` of the part of `sources` a node belongs to. */
export function perPart<N extends ts.Node, T>(
  sources: Sources,
  answer: (part: Sources) => (node: N) => T,
): (node: N) => T {
  // A predicate such as "is this the built-in typed array constructor?" can require
  // a complete binding and call analysis. Only the first actual use in a part needs it.
  const predicate = (part: Sources) => {
    let ask: ((node: N) => T) | undefined;
    return (node: N) => (ask ??= answer(part))(node);
  };
  const parts = programParts(sources);
  if (parts.length === 1) return predicate(sources);
  const answers = new Map(parts.map((part) => [part, predicate(part)]));
  return (node) => answers.get(partOf(sources, node))!(node);
}

/** The sources of the other parts, which startup runs before the program's. */
export const sourcesOfLibraries = (sources: Sources): Sources => programParts(sources).slice(1).flat();

/** From how many characters on a second look at a program costs so much time, or the first one so much memory, that it counts. */
const LARGE_PROGRAM = 250_000;

/** Whether the program's own files are long together. */
export const isLargeProgram = (sourceFiles: readonly ts.SourceFile[]): boolean =>
  ownSources(sourceFiles).reduce(
    (sum, { isDeclarationFile, text }) => sum + (isDeclarationFile ? 0 : text.length),
    0,
  ) >= LARGE_PROGRAM;
