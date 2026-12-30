// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9988) js2's own program: which files belong together, and the errors in their syntax. */
import { isJavaScriptSyntax } from "../shared/js-source-file.js";
import { typeScriptOnlySyntax } from "../shared/typescript-only-syntax.js";
import { createProgram } from "../type-checker.js";
import { ts } from "../ts-api.js";
import { programFiles } from "./program-files.js";

/** What js2 asks of a program, its own or TypeScript's. */
export type SourceProgram = Pick<
  ts.Program,
  | "getCompilerOptions"
  | "getCurrentDirectory"
  | "getRootFileNames"
  | "getSemanticDiagnostics"
  | "getSourceFile"
  | "getSourceFiles"
  | "getSyntacticDiagnostics"
  | "getTypeChecker"
  | "isSourceFileDefaultLibrary"
>;

export interface OwnProgram extends SourceProgram {
  /** The file that `specifier` of an import or re-export names. */
  readonly moduleOf: (specifier: ts.Expression) => ts.SourceFile | undefined;
}

/** What js2's own checker needs of a program. */
export type NamedFiles = Pick<OwnProgram, "getCompilerOptions" | "getSourceFiles" | "moduleOf">;

/** The errors in the syntax of `file`, which its parse keeps and `ts` does not declare. */
export const syntaxErrors = (file: ts.SourceFile): readonly ts.Diagnostic[] => {
  const { parseDiagnostics } = file as unknown as { readonly parseDiagnostics: readonly ts.Diagnostic[] };
  return isJavaScriptSyntax(file) ? [...typeScriptOnlySyntax(file), ...parseDiagnostics] : parseDiagnostics;
};

/** A program of the files that `host` has, for which TypeScript's own is only made when its checker is asked. */
export function sourceProgram(
  roots: readonly string[],
  options: ts.CompilerOptions,
  host: ts.CompilerHost,
): OwnProgram {
  const { files, modules } = programFiles(roots, options, host);
  const byName = new Map(files.map((file) => [file.fileName, file]));
  const getSourceFile = (name: string) => byName.get(name);
  return withFreshChecker(host, {
    getSourceFile,
    moduleOf: (specifier) => getSourceFile(modules.get(specifier) ?? ""),
    getSourceFiles: () => files,
    getRootFileNames: () => roots,
    getCompilerOptions: () => options,
    getCurrentDirectory: () => host.getCurrentDirectory(),
    getSyntacticDiagnostics: (file) =>
      ts.sortAndDeduplicateDiagnostics(
        (file ? [file] : files).flatMap(syntaxErrors),
      ) as readonly ts.DiagnosticWithLocation[],
    isSourceFileDefaultLibrary: ({ fileName, isDeclarationFile, hasNoDefaultLib }) =>
      isDeclarationFile && (hasNoDefaultLib || fileName === host.getDefaultLibFileName(options)),
  });
}

/** Declaring inferred types needs a fresh checker but leaves all import nodes and their targets intact. */
export function withFreshChecker(
  host: ts.CompilerHost,
  graph: Omit<OwnProgram, "getSemanticDiagnostics" | "getTypeChecker">,
): OwnProgram {
  let made: ts.Program | undefined;
  const checked = () =>
    (made ??= createProgram(graph.getRootFileNames(), graph.getCompilerOptions(), {
      ...host,
      getSourceFile: graph.getSourceFile,
    }));
  return {
    ...graph,
    getSemanticDiagnostics: (...asked) => checked().getSemanticDiagnostics(...asked),
    getTypeChecker: () => checked().getTypeChecker(),
  };
}
