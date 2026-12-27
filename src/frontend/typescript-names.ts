// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the name `ts` holds: js2's own copy of TypeScript's parser, scanner, node factory and syntax tests (#9863). */
export * from "./typescript-syntax/syntax.js";

import { ofPackage } from "./typescript-package.js";
/** Not of the copy but of the package, and only for test files and scripts: `src/` uses type-checker.ts instead. */
export const createCompilerHost = ofPackage("createCompilerHost");
export const createProgram = ofPackage("createProgram");
export const getPreEmitDiagnostics = ofPackage("getPreEmitDiagnostics");
export const transpile = ofPackage("transpile");
export const transpileModule = ofPackage("transpileModule");
