// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { compileProject, type CompileOptions, wrapCompiledExports } from "../../src/index.js";
import { instantiateProject } from "./instantiate-project.js";

/**
 * The exports of a project whose `files` are written to disk, the entry first. CommonJS files are linked only there:
 * `compileMulti` takes its texts for ES modules.
 */
export async function projectExports(
  files: Readonly<Record<string, string>>,
  options?: CompileOptions,
): Promise<Record<string, any>> {
  const directory = mkdtempSync(join(tmpdir(), "js2-project-"));
  try {
    for (const [name, text] of Object.entries(files)) {
      const path = join(directory, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
    const result = await compileProject(join(directory, Object.keys(files)[0]!), options);
    const { instance } = await instantiateProject(result);
    return wrapCompiledExports(result, instance);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
