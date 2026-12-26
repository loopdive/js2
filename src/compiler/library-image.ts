// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9482) Several realm libraries compiled as one, once for all programs. A build that has to be quick puts a program
 * that needs any of them on the image, instead of compiling their texts with it.
 */
import type { MultiTypedAST } from "../checker/index.js";
import { CONSOLE_LIBRARY, WHOLE_CONSOLE } from "./console-library.js";
import { HOST_LIBRARIES } from "./global-libraries.js";
import { globalConflict } from "../ir/realm-library/demand.js";
import { DATE_SLOTS } from "../runtime/platform/embedder/host-services.js";
import type { CompiledLibrary } from "./program-library.js";
import type { SourceSupply } from "./realm-library-supply.js";
import { namesBuiltinsAtRunTime, obtainableGlobals } from "./run-time-names.js";
import { joinWebLibrary } from "./web-library.js";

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

/** The same, and `libraries`. */
export const imageWith = (libraries: readonly SourceSupply[]): LibraryImageSource => ({
  text: [WHOLE_CONSOLE, ...joinWebLibrary(libraries).map(inBlock)].join(""),
  holds: [CONSOLE_LIBRARY, ...libraries.map(({ library }) => library)].map(({ name }) => name),
  globals: libraries.flatMap(({ library }) => library.globals),
});

/** With what every host has beyond the language. */
export const HOST_IMAGE: LibraryImageSource = imageWith(HOST_LIBRARIES);

/**
 * (#9595) How many slots of its library a program can ask, and undefined where that may be all. Its text tells: the realm
 * brings a clock with things that never read it, such as every `constructor`. No library but Node's draws random numbers.
 */
function neededSlots({ sourceFiles, checker }: MultiTypedAST): number | undefined {
  const mayObtain = obtainableGlobals(sourceFiles, checker);
  if (mayObtain("Atomics")) return undefined;
  return mayObtain("Date") ? DATE_SLOTS : 0;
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
  const onlyReached = !namesBuiltinsAtRunTime(ast.sourceFiles, ast.checker);
  return { ...image.load(), globals: image.source.globals, onlyReached, neededSlots: neededSlots(ast) };
}
