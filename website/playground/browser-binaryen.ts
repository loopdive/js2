// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10217) `src/optimize.ts` loads Binaryen from here. A browser cannot find a package by its name. */
import binaryenUrl from "binaryen/index.js?url";

Object.assign(globalThis, { __js2wasmBinaryenModuleSpecifier: binaryenUrl });
