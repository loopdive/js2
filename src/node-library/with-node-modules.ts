// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NodeImportOptions, ProgramFiles } from "./module-files.js";
import { mayImportNodeModule } from "./shipped-modules.js";

/** `program` with the modules of Node that it imports. Their texts load only for a program that may import one. */
export async function withNodeModules<Program extends ProgramFiles>(
  program: Program,
  options?: NodeImportOptions,
): Promise<Program> {
  if (!mayImportNodeModule(program.files)) return program;
  const { joinNodeModules } = await import("./module-files.js");
  return { ...program, ...joinNodeModules(program, options) };
}
