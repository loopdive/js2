// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9482) Several realm libraries compiled as one, once for all programs. A build that has to be quick puts a program
 * that needs any of them on the image, instead of compiling their texts with it.
 */
import type { MultiTypedAST } from "../checker/index.js";
import { CONSOLE_LIBRARY, WHOLE_CONSOLE } from "./console-library.js";
import { HOST_LIBRARIES } from "./global-libraries.js";
import { globalConflict } from "../ir/realm-library/demand.js";
import type { CompiledLibrary } from "./program-library.js";
import type { SourceSupply } from "./realm-library-supply.js";
import { namesBuiltinsAtRunTime } from "./run-time-names.js";
import { joinWebLibrary, WEB_LIBRARY_PARTS } from "./web-library.js";

/** What an image is compiled from. */
export interface LibraryImageSource {
  /** The Module to compile. */
  readonly text: string;
  /** The names of the libraries it holds. */
  readonly holds: readonly string[];
  readonly globals: readonly string[];
}

export interface LibraryImage {
  readonly source: LibraryImageSource;
  /** Asked for each program that needs one of its libraries, and never for another. */
  readonly load: () => CompiledLibrary;
}

/** The text of a Module in a scope of its own: two libraries may share functions, and each has them. */
const inBlock = ({ text }: SourceSupply): string => `{\n${text.replaceAll("export {};\n", "")}}\n`;

/** How a program prints objects. */
export const CONSOLE_IMAGE: LibraryImageSource = { text: WHOLE_CONSOLE, holds: [CONSOLE_LIBRARY.name], globals: [] };

/** `base` with the libraries of `supplies`. */
const withLibraries = (
  base: LibraryImageSource,
  supplies: readonly SourceSupply[],
  texts: readonly SourceSupply[] = supplies,
): LibraryImageSource => ({
  text: base.text + texts.map(inBlock).join(""),
  holds: [...base.holds, ...supplies.map(({ library }) => library.name)],
  globals: [...base.globals, ...supplies.flatMap(({ library }) => library.globals)],
});

/** The same, and what every host has beyond the language. Its clock and timers cannot ask the host for the time. */
export const HOST_IMAGE = withLibraries(CONSOLE_IMAGE, HOST_LIBRARIES);

/** (#9643) The same, and the classes of the web platform. */
export const WEB_IMAGE = withLibraries(HOST_IMAGE, WEB_LIBRARY_PARTS, joinWebLibrary(WEB_LIBRARY_PARTS));

/**
 * The image a program that needs `sources` can be on: the first that holds them all. It brings all its globals, also those
 * that the program does not need, so an entry that declares one of them otherwise than a library allows is refused.
 */
export function imageOf(
  images: readonly LibraryImage[],
  sources: readonly SourceSupply[],
  { sourceFiles, checker, entryFile }: MultiTypedAST,
  scriptGoal: boolean,
): CompiledLibrary | undefined {
  if (sources.length === 0) return undefined;
  const image = images.find(({ source }) => sources.every(({ library }) => source.holds.includes(library.name)));
  const conflict = image && globalConflict(entryFile, image.source.globals, scriptGoal);
  if (conflict) throw new Error(conflict);
  // The libraries themselves pick no built-in by a value, so only the program's keys count.
  return (
    image && {
      ...image.load(),
      globals: image.source.globals,
      onlyReached: !namesBuiltinsAtRunTime(sourceFiles, checker),
    }
  );
}
