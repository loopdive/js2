// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The modules of Python's own library that evaluated programs can import, written in Python. */
import { pythonFiles, pythonLibrary } from "../../../../stdlib/generated/python-library.js";
import type { SourceFile } from "../program.js";
import type { StagedLibrary } from "../libraries.js";
import { COLLECTIONS, COLLECTIONS_ABC } from "./collections.js";
import { DATACLASSES } from "./dataclasses.js";
import { EXCEPTIONS } from "./exceptions.js";
import { RANDOM } from "./random.js";
import { CLOCKS, TIME } from "./time.js";
import { TOOLS } from "./tools.js";
import { TYPING } from "./typing.js";

/** These modules have a complete Python implementation when the C accelerator is missing. */
export const OPTIONAL_ACCELERATORS: ReadonlySet<string> = new Set(["_abc", "_bisect", "_heapq"]);

// Evaluated classes live for the duration of their evaluation. Limit this
// subset to those keys. Arbitrary objects would require weak references.
const CLASS_SETS = `
class WeakSet:
    def __init__(self):
        self.data = {}

    def add(self, cls):
        assert isinstance(cls, type), "weak references to objects are not supported"
        self.data[cls] = None

    def __contains__(self, cls):
        return isinstance(cls, type) and cls in self.data

    def __iter__(self):
        return iter(self.data.copy())

    def __len__(self):
        return len(self.data)

    def clear(self):
        self.data.clear()
`;

export const STANDARD: StagedLibrary = {
  modules: new Map([
    ["builtins", EXCEPTIONS],
    ["_weakrefset", CLASS_SETS],
    ["collections", COLLECTIONS],
    ["colorsys", pythonLibrary("colorsys")!],
    ["collections.abc", COLLECTIONS_ABC],
    ["dataclasses", DATACLASSES],
    ["time", TIME],
    ["typing", TYPING],
    ["typing_extensions", TYPING],
    ...TOOLS,
    ...RANDOM,
  ]),
  kernels: [CLOCKS],
};

/** The remaining bundled sources run as user Python so their exceptions reach their callers. */
export const ORIGINALS: ReadonlyMap<string, SourceFile> = new Map(
  [...pythonFiles]
    .filter(([module]) => !STANDARD.modules.has(module))
    .map(([module, name]) => [module, { name, text: pythonLibrary(module)! }]),
);
