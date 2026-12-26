// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The modules of Python's own library that are here as Python. */
import { pythonLibrary } from "../../stdlib/generated/python-library.js";
import { ANY } from "./any-code.js";
import { DICTIONARIES } from "./dictionary-code.js";
import { FORMATS } from "./format-code.js";
import { ITERABLES } from "./iterables.js";
import { JSON_MODULE } from "./json-code.js";
import { LISTS } from "./list-code.js";
import { parsePython } from "./parser.js";
import type { ImportedNames, Statement } from "./syntax.js";
import { TEXTS } from "./text-code.js";
import { TEXTWRAP_MODULE } from "./textwrap-code.js";

/** The name of `iterables.ts`, which no program can write. */
export const ITERABLES_MODULE = "<iterables>";

/** The name of `dictionary-code.ts`. */
export const DICTIONARIES_MODULE = "<dictionaries>";

/** The name of `text-code.ts`. */
export const TEXTS_MODULE = "<texts>";

/** The name of `format-code.ts`. */
export const FORMATS_MODULE = "<formats>";

/** The name of `list-code.ts`. */
export const LISTS_MODULE = "<lists>";

/** The name of `any-code.ts`. */
export const ANY_MODULE = "<any>";

const OWN: ReadonlyMap<string, string> = new Map([
  [ITERABLES_MODULE, ITERABLES],
  [DICTIONARIES_MODULE, DICTIONARIES],
  [ANY_MODULE, ANY],
  [LISTS_MODULE, LISTS],
  [FORMATS_MODULE, FORMATS],
  [TEXTS_MODULE, TEXTS],
  ["json", JSON_MODULE],
  ["textwrap", TEXTWRAP_MODULE],
]);

export const isOwnCode = (name: string): boolean => OWN.has(name);

/** The modules whose names stand for types alone. */
export const TYPING: ReadonlySet<string> = new Set(["typing", "collections.abc"]);

/** Whether `statement` imports from one of them, whatever files the program has. */
export const isLibrary = ({ module }: ImportedNames): boolean =>
  TYPING.has(module) || OWN.has(module) || pythonLibrary(module) !== undefined;

/** The code of the module `name`; undefined if it is not here. */
export function libraryCode(name: string): readonly Statement[] | undefined {
  const text = OWN.get(name) ?? pythonLibrary(name);
  return text === undefined ? undefined : parsePython(text);
}
