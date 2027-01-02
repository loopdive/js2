// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * NumPy for evaluated programs: its own loops in C and functions in Python, taken from its sources as they are
 * (`generated/`), on arrays of our own (`arrays.ts`), because NumPy's are C on objects of Python.
 */
import type { StagedLibrary } from "../libraries.js";
import { ARRAYS } from "./arrays.js";
import * as sources from "./generated/sources.js";
import { MODULES } from "./modules.js";
import { BEFORE_LOOPS, LOOP_KERNELS } from "./kernels.js";
import { BEFORE_DRAGON4, PRINTING_KERNELS } from "./printing.js";
import { TYPES } from "./types.js";
import { UMATH } from "./umath.js";

export const NUMPY: StagedLibrary = {
  modules: new Map([
    ["numpy._core.multiarray", ARRAYS],
    ["numpy._core.numerictypes", TYPES],
    ["numpy._core.umath", UMATH],
    ...MODULES,
  ]),
  kernels: [BEFORE_LOOPS + sources.LOOPS + LOOP_KERNELS, BEFORE_DRAGON4 + sources.DRAGON4 + PRINTING_KERNELS],
};
