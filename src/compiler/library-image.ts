// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9482) Several realm libraries compiled as one, once for all programs. A build that has to be quick puts a program
 * that needs any of them on the image, instead of compiling their texts with it.
 */
import type { MultiTypedAST } from "../checker/index.js";
import { CONSOLE_LIBRARY, consoleLibrary, WHOLE_CONSOLE } from "./console-library.js";
import { HOST_LIBRARIES } from "./global-libraries.js";
import { globalConflict } from "../ir/realm-library/demand.js";
import { INTL_LIBRARY } from "./intl-library.js";
import { TEMPORAL_LIBRARY } from "./temporal-library.js";
import { DATE_SLOTS, TIME_SLOTS } from "../runtime/platform/embedder/host-services.js";
import type { CompiledLibrary } from "./program-library.js";
import { isProven, type SourceSupply, withUses } from "./realm-library-supply.js";
import { namesBuiltinsAtRunTime, obtainableGlobals } from "./run-time-names.js";
import { PERFORMANCE_LIBRARY, TIMER_LIBRARY } from "./timer-libraries.js";
import { CRYPTO_LIBRARY, joinWebLibrary, WEB_LIBRARY_PARTS } from "./web-library.js";

export interface LibraryImageContent {
  /** The names of the libraries it holds. */
  readonly holds: readonly string[];
  readonly globals: readonly string[];
  /**
   * (#10806) Whether it only adds to the realm until a program names one of its libraries. A name that a program composes
   * may lead to one that is not proven (`structuredClone`, `WritableStream`): these store in objects of their own alone.
   */
  readonly onlyAdds?: boolean;
  /** Whether it picks built-ins by a value and reads the time unasked, so that no program tells what of it can run. */
  readonly actsUnasked?: boolean;
}

/** What an image is compiled from. */
export interface LibraryImageSource extends LibraryImageContent {
  /** The Module to compile. */
  readonly text: string;
}

export interface LibraryImage {
  readonly source: LibraryImageContent;
  /** Asked for each program that needs one of its libraries, and never for another. */
  readonly load: () => CompiledLibrary;
}

/** The text of a Module in a scope of its own: two libraries may share functions, and each has them. */
const inBlock = ({ text }: Pick<SourceSupply, "text">): string => `{\n${text.replaceAll("export {};\n", "")}}\n`;

/** How a program prints objects. */
export const CONSOLE_IMAGE: LibraryImageSource = {
  text: WHOLE_CONSOLE,
  holds: [CONSOLE_LIBRARY.name],
  globals: [],
  onlyAdds: true,
};

const globalsOf = (supplies: readonly SourceSupply[]): readonly string[] =>
  supplies.flatMap(({ library }) => library.globals);

/**
 * The console library and `libraries`, a Module: in a Script, their functions would be global. Their texts have megabytes,
 * so they are joined where one asks for the text.
 */
const imageWith = (libraries: readonly SourceSupply[], onlyAdds: boolean): LibraryImageSource => ({
  get text() {
    return [{ text: WHOLE_CONSOLE }, ...joinWebLibrary(libraries)].map(inBlock).join("") + "export {};\n";
  },
  holds: [CONSOLE_LIBRARY, ...libraries.map(({ library }) => library)].map(({ name }) => name),
  globals: globalsOf(libraries),
  onlyAdds,
});

/** What every host has beyond the language. */
export const HOST_IMAGE = imageWith(HOST_LIBRARIES, true);

/** (#9828) The same, and the classes of the web platform. */
const WEB_LIBRARIES = [...HOST_LIBRARIES, ...WEB_LIBRARY_PARTS];
export const WEB_IMAGE = imageWith(WEB_LIBRARIES, true);

/** (#9858) The same, and `Temporal` and `Intl` with all its languages: a program often has one of them beside a class. */
const INTL_LIBRARIES = [...WEB_LIBRARIES, TEMPORAL_LIBRARY, INTL_LIBRARY];
export const INTL_IMAGE = imageWith(INTL_LIBRARIES, false);

/** The globals of an image whose library, or one it uses, is as `matches` says. */
const globalsThat = (matches: (supply: SourceSupply) => boolean): readonly string[] =>
  globalsOf(INTL_LIBRARIES.filter((supply) => withUses(supply).some(matches)));

/** Calls the function, or keeps it to call it later. */
const readsClock = ({ text }: SourceSupply): boolean => /\bDate\.now\b/.test(text);

/** What asks for random bits, for a wait or the monotonic clock, and for the date alone. */
const NEED_ALL_SLOTS = globalsThat((used) => used === CRYPTO_LIBRARY);
const NEED_TIME_SLOTS = ["Atomics", ...globalsThat((used) => used === TIMER_LIBRARY || used === PERFORMANCE_LIBRARY)];
const NEED_DATE_SLOTS = ["Date", ...globalsThat(readsClock)];

/**
 * (#9595) How many slots of its library a program can ask, and undefined where that may be all. Its text tells, with what
 * the libraries it can obtain ask: the realm brings a clock with things that never read it, such as every `constructor`.
 */
export function neededSlots(
  { sourceFiles, checker }: MultiTypedAST,
  sources: readonly SourceSupply[],
): number | undefined {
  const mayObtain = obtainableGlobals(sourceFiles, checker);
  if (NEED_ALL_SLOTS.some(mayObtain)) return undefined;
  if (NEED_TIME_SLOTS.some(mayObtain)) return TIME_SLOTS;
  // `toLocaleString("de")` brings a library whose global the program does not name.
  const brought = globalsOf(sources);
  return NEED_DATE_SLOTS.some((name) => brought.includes(name) || mayObtain(name)) ? DATE_SLOTS : 0;
}

/**
 * (#10806) Whether the built-ins are for a program on the image as the language has them: each library that it names is
 * proven, and the one that shows its objects.
 */
function leavesBuiltIns(
  { onlyAdds }: LibraryImageContent,
  sources: readonly SourceSupply[],
  ast: MultiTypedAST,
): boolean {
  const shown = consoleLibrary(ast);
  return onlyAdds === true && [...sources, ...(shown ? [shown] : [])].every(isProven);
}

/**
 * The image a program that needs `sources` can be on: the first that holds them all. It brings all its globals, also those
 * that the program does not need, so an entry that declares one of them otherwise than a library allows is refused.
 */
export function imageOf(
  images: readonly LibraryImage[],
  sources: readonly SourceSupply[],
  ast: MultiTypedAST,
  scriptGoal: boolean,
): CompiledLibrary | undefined {
  if (sources.length === 0) return undefined;
  const image = images.find(({ source }) => sources.every(({ library }) => source.holds.includes(library.name)));
  const conflict = image && globalConflict(ast.entryFile, image.source.globals, scriptGoal);
  if (conflict) throw new Error(conflict);
  if (!image) return undefined;
  if (image.source.actsUnasked) return { ...image.load(), globals: image.source.globals };
  // The libraries pick no built-in by a value that the program has not obtained already, so only the program counts.
  const onlyReached = !namesBuiltinsAtRunTime(ast.sourceFiles, ast.checker);
  // What the library says of itself comes last: who cuts a program into parts has counted the slots of all.
  return {
    globals: image.source.globals,
    onlyReached,
    leavesBuiltIns: leavesBuiltIns(image.source, sources, ast),
    neededSlots: neededSlots(ast, sources),
    ...image.load(),
  };
}
