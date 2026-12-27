// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The modules of Python's own library that evaluated programs can import, written in Python. */
import type { StagedLibrary } from "../libraries.js";
import { DATACLASSES } from "./dataclasses.js";
import { EXCEPTIONS } from "./exceptions.js";
import { CLOCKS, TIME } from "./time.js";

export const STANDARD: StagedLibrary = {
  modules: new Map([
    ["builtins", EXCEPTIONS],
    ["dataclasses", DATACLASSES],
    ["time", TIME],
  ]),
  kernels: CLOCKS,
};
