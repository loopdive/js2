// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A program with some of its files replaced after it was checked. */
import { createProgram } from "../type-checker.js";
import { ts } from "../ts-api.js";
import type { SourceProgram } from "./source-program.js";

/** The program `program` is, with `files` in the place of its files of those names. */
export function programWith(program: SourceProgram, files: readonly ts.SourceFile[]): ts.Program {
  const replaced = new Map(files.map((file) => [file.fileName, file]));
  const fileOf = (name: string) => replaced.get(name) ?? program.getSourceFile(name);
  const library = program.getSourceFiles().find((source) => program.isSourceFileDefaultLibrary(source));
  return createProgram(program.getRootFileNames(), program.getCompilerOptions(), {
    getSourceFile: fileOf,
    fileExists: (name) => fileOf(name) !== undefined,
    readFile: (name) => fileOf(name)?.text,
    getDefaultLibFileName: () => library?.fileName ?? "lib.d.ts",
    writeFile: () => {},
    getCurrentDirectory: () => program.getCurrentDirectory(),
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
  });
}
