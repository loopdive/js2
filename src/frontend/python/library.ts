// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The modules of Python's own library that are here as Python. */
import { pythonLibrary } from "../../stdlib/generated/python-library.js";
import { parsePython } from "./parser.js";
import type { ImportedNames, Statement } from "./syntax.js";

/** Whether `statement` imports from one of them, whatever files the program has. */
export const isLibrary = ({ module }: ImportedNames): boolean => pythonLibrary(module) !== undefined;

/** The code of the module `name`; undefined if it is not here. */
export function libraryCode(name: string): readonly Statement[] | undefined {
  const text = pythonLibrary(name);
  return text === undefined ? undefined : parsePython(text);
}
