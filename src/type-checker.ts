// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

// All that js2 still takes from the `typescript` package when it runs (#9863): the checker, module resolution,
// project files, the emitter. The syntax comes from js2's own copy, so a host of these functions hands out trees of
// that copy; both have the same version, so they number kinds and flags alike.
import typescript from "typescript";
import { ts } from "./frontend/typescript.js";

export const createDocumentRegistry = typescript.createDocumentRegistry;
export const createLanguageService = typescript.createLanguageService;
export const createProgram = typescript.createProgram;
export const findConfigFile = typescript.findConfigFile;
export const parseJsonConfigFileContent = typescript.parseJsonConfigFileContent;
export const readConfigFile = typescript.readConfigFile;
export const resolveModuleName = typescript.resolveModuleName;
export const ScriptSnapshot = typescript.ScriptSnapshot;
export const sys = typescript.sys;
export const transform = typescript.transform;
export const transpileModule = typescript.transpileModule;
export const visitEachChild = typescript.visitEachChild;

type SymbolClass = new (flags: ts.SymbolFlags, name: string) => ts.Symbol;
const { objectAllocator } = typescript as unknown as { objectAllocator: { getSymbolConstructor(): SymbolClass } };
/** (#9912) A symbol of the class the checker makes its own of, which TypeScript's public types leave out. */
export const createSymbol = (flags: ts.SymbolFlags, name: string): ts.Symbol =>
  new (objectAllocator.getSymbolConstructor())(flags, name);

/** TypeScript's host of files on disk, with trees of js2's own parser. */
export function createCompilerHost(options: ts.CompilerOptions): ts.CompilerHost {
  const host = typescript.createCompilerHost(options);
  host.getSourceFile = (fileName, languageVersionOrOptions) => {
    const text = host.readFile(fileName);
    return text === undefined ? undefined : ts.createSourceFile(fileName, text, languageVersionOrOptions);
  };
  return host;
}
