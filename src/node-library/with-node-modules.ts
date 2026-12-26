// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NodeImportOptions, ProgramFiles } from "./module-files.js";
import { mayImportNodeModule, mayReadProcess } from "./shipped-modules.js";

/** `program` with the modules of Node that it uses. Their texts load only for a program that may use one. */
export async function withNodeModules<Program extends ProgramFiles>(
  program: Program,
  options?: NodeImportOptions,
): Promise<Program> {
  // A command has the global `process` too.
  const mayUse =
    mayImportNodeModule(program.files) || (options?.provided !== undefined && mayReadProcess(program.files));
  if (!mayUse) return program;
  const { joinNodeModules } = await import("./module-files.js");
  return { ...program, ...joinNodeModules(program, options) };
}
