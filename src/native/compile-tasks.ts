// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { execFile } from "node:child_process";
import { clangFailure, NativeBuildError } from "./clang.js";
import type { ObjectTask } from "./object-store.js";

interface Task extends Pick<ObjectTask, "args"> {
  save?(): void;
}

function compile(compiler: string, args: string[]) {
  return new Promise<void>((resolve, reject) => {
    execFile(compiler, args, (error, _stdout, stderr) => {
      if (!error) resolve();
      else if (typeof error.code === "number") reject(clangFailure(compiler, stderr));
      else reject(new NativeBuildError(`cannot run ${compiler}: ${error.message}`));
    });
  });
}

/** Stop taking work on failure. The caller must be free to clean the folder when this promise settles. */
export async function compileTasks(compiler: string, tasks: readonly Task[], limit: number) {
  let next = 0;
  async function worker() {
    try {
      while (next < tasks.length) {
        const task = tasks[next++]!;
        await compile(compiler, task.args);
        task.save?.();
      }
    } catch (error) {
      next = tasks.length;
      throw error;
    }
  }
  const done = await Promise.allSettled(Array.from({ length: Math.min(limit, tasks.length) }, worker));
  for (const result of done) if (result.status === "rejected") throw result.reason;
}

/** Preserve input order even when clang finishes out of order. Precompiled large bodies stay unchanged. */
export function profileLinker(
  compiler: string,
  flags: string[],
  files: string[],
  link: (files: string[], output: string, extra: string[]) => void,
  jobs: number,
) {
  const sources = files.filter((path) => !path.endsWith(".o"));
  const objects = files.map((path) => (path.endsWith(".o") ? path : path + ".o"));
  return async (output: string, extra: string[]) => {
    const options = [...flags, ...extra];
    const tasks = sources.map((source) => ({ args: [...options, "-c", source, "-o", source + ".o"] }));
    await compileTasks(compiler, tasks, jobs);
    link(objects, output, extra);
  };
}
