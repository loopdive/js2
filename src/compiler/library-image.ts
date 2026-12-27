// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9482) Several realm libraries compiled as one, once for all programs. A build that has to be quick puts a program
 * that needs any of them on the image, instead of compiling their texts with it.
 */
import type { MultiTypedAST } from "../checker/index.js";
import { CONSOLE_LIBRARY, WHOLE_CONSOLE } from "./console-library.js";
import { HOST_LIBRARIES } from "./global-libraries.js";
import { globalConflict } from "../ir/realm-library/demand.js";
import { DATE_SLOTS, TIME_SLOTS } from "../runtime/platform/embedder/host-services.js";
import type { CompiledLibrary } from "./program-library.js";
import { type SourceSupply, withUses } from "./realm-library-supply.js";
import { namesBuiltinsAtRunTime, obtainableGlobals } from "./run-time-names.js";
import { PERFORMANCE_LIBRARY, TIMER_LIBRARY } from "./timer-libraries.js";
import { CRYPTO_LIBRARY, joinWebLibrary, WEB_LIBRARY_PARTS } from "./web-library.js";

export interface LibraryImageContent {
  /** The names of the libraries it holds. */
  readonly holds: readonly string[];
  readonly globals: readonly string[];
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
const inBlock = ({ text }: SourceSupply): string => `{\n${text.replaceAll("export {};\n", "")}}\n`;

/** How a program prints objects. */
export const CONSOLE_IMAGE: LibraryImageSource = { text: WHOLE_CONSOLE, holds: [CONSOLE_LIBRARY.name], globals: [] };

/** The console library and `libraries`. */
const imageWith = (libraries: readonly SourceSupply[]): LibraryImageSource => ({
  text: [WHOLE_CONSOLE, ...joinWebLibrary(libraries).map(inBlock)].join(""),
  holds: [CONSOLE_LIBRARY, ...libraries.map(({ library }) => library)].map(({ name }) => name),
  globals: libraries.flatMap(({ library }) => library.globals),
});

/** What every host has beyond the language. */
export const HOST_IMAGE = imageWith(HOST_LIBRARIES);

/** (#9828) The same, and the classes of the web platform. */
const IMAGE_LIBRARIES = [...HOST_LIBRARIES, ...WEB_LIBRARY_PARTS];
export const WEB_IMAGE = imageWith(IMAGE_LIBRARIES);

/** The globals of an image whose library, or one it uses, is as `matches` says. */
const globalsThat = (matches: (supply: SourceSupply) => boolean): readonly string[] =>
  IMAGE_LIBRARIES.filter((supply) => withUses(supply).some(matches)).flatMap(({ library }) => library.globals);

/** What asks for random bits, for a wait or the monotonic clock, and for the date alone. */
const NEED_ALL_SLOTS = globalsThat((used) => used === CRYPTO_LIBRARY);
const NEED_TIME_SLOTS = ["Atomics", ...globalsThat((used) => used === TIMER_LIBRARY || used === PERFORMANCE_LIBRARY)];
const NEED_DATE_SLOTS = ["Date", ...globalsThat(({ text }) => text.includes("Date.now()"))];

/**
 * (#9595) How many slots of its library a program can ask, and undefined where that may be all. Its text tells, with what
 * the libraries it can obtain ask: the realm brings a clock with things that never read it, such as every `constructor`.
 */
export function neededSlots({ sourceFiles, checker }: MultiTypedAST): number | undefined {
  const mayObtain = obtainableGlobals(sourceFiles, checker);
  if (NEED_ALL_SLOTS.some(mayObtain)) return undefined;
  if (NEED_TIME_SLOTS.some(mayObtain)) return TIME_SLOTS;
  return NEED_DATE_SLOTS.some(mayObtain) ? DATE_SLOTS : 0;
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
  const library = image.load();
  // The parts of one program agree on the slots, so who cut it has counted them.
  const slots = library.part ? library.neededSlots : neededSlots(ast);
  return { ...library, globals: image.source.globals, onlyReached, neededSlots: slots };
}
