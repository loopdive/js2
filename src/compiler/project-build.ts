// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Resolve every time, including on a cache hit. Load the whole-program compiler only when there is work for it.

import type { CompileOptions, CompileResult } from "../index.js";
import { keptBuild } from "../ir-option/build-store.js";
import type { IrPathProgram } from "../ir-option/compile.js";
import { resolveProject, type ImportStore, type ResolvedProject } from "../project-resolution.js";
import { failResult } from "./output.js";

type BeforeCompile = (program: IrPathProgram, options: CompileOptions) => Promise<void>;

export function buildProgram(
  program: IrPathProgram,
  options: CompileOptions = {},
  beforeCompile?: BeforeCompile,
): Promise<CompileResult> {
  return keptBuild({ program, options }, async () => {
    await beforeCompile?.(program, options);
    const { compileOnIrPath } = await import("../ir-option/compile.js");
    return compileOnIrPath(program, options);
  });
}

export async function buildProject(
  entryFile: string,
  options?: CompileOptions,
  beforeCompile?: BeforeCompile,
  imports?: ImportStore,
): Promise<CompileResult> {
  return buildResolvedProject(resolveProject(entryFile, options, imports), beforeCompile);
}

export async function buildResolvedProject(
  project: ResolvedProject,
  beforeCompile?: BeforeCompile,
): Promise<CompileResult> {
  if (project.failures.length > 0) return failResult(project.failures.map((failure) => ({ ...failure })));
  return buildProgram(project.program, project.options, beforeCompile);
}
