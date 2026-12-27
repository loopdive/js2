// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The modules of Python's own library that evaluated programs can import, written in Python. */
import { pythonLibrary } from "../../../../stdlib/generated/python-library.js";
import type { StagedLibrary } from "../libraries.js";
import { COLLECTIONS, COLLECTIONS_ABC } from "./collections.js";
import { DATACLASSES } from "./dataclasses.js";
import { EXCEPTIONS } from "./exceptions.js";
import { TEXT_METHODS } from "./text-methods.js";
import { CLOCKS, TIME } from "./time.js";
import { TOOLS } from "./tools.js";
import { TYPING } from "./typing.js";

export const STANDARD: StagedLibrary = {
  modules: new Map([
    ["builtins", EXCEPTIONS],
    ["_text_methods", TEXT_METHODS],
    ["collections", COLLECTIONS],
    ["colorsys", pythonLibrary("colorsys")!],
    ["collections.abc", COLLECTIONS_ABC],
    ["dataclasses", DATACLASSES],
    ["time", TIME],
    ["typing", TYPING],
    ["typing_extensions", TYPING],
    ...TOOLS,
  ]),
  kernels: CLOCKS,
};
