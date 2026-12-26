// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the name `ts` holds: js2's own copy of TypeScript's parser, scanner, node factory and syntax tests (#9863). */
export * from "./typescript-syntax/syntax.js";
/** Of the package, for test files and scripts alone; `src/` takes what needs it from type-checker.ts. */
export { createCompilerHost, createProgram, getPreEmitDiagnostics, transpile, transpileModule } from "typescript";
