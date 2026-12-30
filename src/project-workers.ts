// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { threadedSource } from "./compiler/worker-programs.js";
import type { CompileOptions } from "./index.js";
import type { IrPathProgram } from "./ir-option/compile.js";
import { resolveProject, type ResolvedProject } from "./project-resolution.js";
import { projectGuestFilename } from "./resolve/keyed-project-graph.js";
import { scriptLaunch } from "./shared/contracts/script-command.js";
import { isWasiCommand } from "./target-profile.js";

/** Node resolves Worker paths from cwd, independently of the importing module.
 * Only link real files inside the project. No host paths survive in the launch table. */
export function withWorkerFiles({ program, rootDir }: ResolvedProject, options?: CompileOptions): IrPathProgram {
  if (!isWasiCommand(options)) return program;
  const paths: Record<string, string> = {};
  const programs: Record<string, IrPathProgram> = {};
  const directories = new Set(["/", ...(options?.resolve?.workerDirectories ?? [])]);
  function link(cwd: string, script: string): boolean {
    let filename: string;
    try {
      filename = scriptLaunch({ cwd, script }).filename;
      if (!programs[filename]) {
        const real = realpathSync(join(rootDir, filename));
        if (!projectGuestFilename(realpathSync(rootDir), real) || !statSync(real).isFile()) return false;
      }
    } catch {
      return false;
    }
    if (!programs[filename]) {
      const child = resolveProject(join(rootDir, filename), {
        ...options,
        resolve: { ...options?.resolve, projectRoot: rootDir, commonJsEval: undefined, moduleEval: undefined },
      });
      if (child.failures.length) return false;
      programs[filename] = child.program;
    }
    paths[script.startsWith("/") ? script : cwd + "\0" + script] = filename;
    return true;
  }
  const source = threadedSource(program.files, (script) => {
    if (script.startsWith("/")) return link("/", script);
    if (!/^\.\.?\//.test(script)) return false;
    let found = false;
    for (const cwd of directories) if (link(cwd, script)) found = true;
    return found;
  });
  return source && Object.keys(paths).length ? { ...program, workerFiles: { source, paths, programs } } : program;
}
