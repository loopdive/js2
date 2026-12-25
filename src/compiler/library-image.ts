// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9482) Several realm libraries compiled as one, once for all programs. A build that has to be quick puts a program
 * that needs any of them on the image, instead of compiling their texts with it.
 */
import type { MultiTypedAST } from "../checker/index.js";
import { CONSOLE_LIBRARY, WHOLE_CONSOLE } from "./console-library.js";
import { HOST_LIBRARIES } from "./global-libraries.js";
import type { CompiledLibrary } from "./program-library.js";
import type { SourceSupply } from "./realm-library-supply.js";
import { namesBuiltinsAtRunTime } from "./run-time-names.js";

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
const inBlock = ({ text }: SourceSupply): string => `{\n${text.replace("export {};\n", "")}}\n`;

/** How a program prints objects, and what every host has beyond the language. */
export const HOST_IMAGE: LibraryImageSource = {
  text: [WHOLE_CONSOLE, ...HOST_LIBRARIES.map(inBlock)].join(""),
  holds: [CONSOLE_LIBRARY, ...HOST_LIBRARIES.map(({ library }) => library)].map(({ name }) => name),
  globals: HOST_LIBRARIES.flatMap(({ library }) => library.globals),
};

/** The image a program that needs `sources` can be on: the first that holds them all. */
export function imageOf(
  images: readonly LibraryImage[],
  sources: readonly SourceSupply[],
  { sourceFiles, checker }: MultiTypedAST,
): CompiledLibrary | undefined {
  if (sources.length === 0) return undefined;
  const image = images.find(({ source }) => sources.every(({ library }) => source.holds.includes(library.name)));
  // The libraries themselves pick no built-in by a value, so only the program's keys count.
  return (
    image && {
      ...image.load(),
      globals: image.source.globals,
      onlyReached: !namesBuiltinsAtRunTime(sourceFiles, checker),
    }
  );
}
