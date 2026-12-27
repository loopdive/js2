// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

// All that js2 still takes from the `typescript` package when it runs (#9863): the checker, module resolution,
// project files, the emitter. The syntax comes from js2's own copy, so a host passed to these functions hands out trees of
// that copy; both have the same version, so they number kinds and flags alike.
import typescript from "typescript";

export const createProgram = typescript.createProgram;
export const parseJsonConfigFileContent = typescript.parseJsonConfigFileContent;
export const preProcessFile = typescript.preProcessFile;
export const readConfigFile = typescript.readConfigFile;
export const resolveModuleName = typescript.resolveModuleName;
export const sys = typescript.sys;
export const transpileModule = typescript.transpileModule;
