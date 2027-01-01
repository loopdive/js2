// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { execFile } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { llvmObjectStore, objectHash, type NativeObjectStore } from "./llvm-objects.js";
import { clangFailure, NativeBuildError, type ClangTool, type LlvmObjects } from "./clang.js";
import type { ObjectTask } from "./object-store.js";

type Task = { args: string[]; save?(): void };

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

/** Restore a unit in its link slot or save it after a successful compilation. */
export function llvmTask(cache: LlvmObjects, source: string, variant: string, key: string): ObjectTask | undefined {
  const object = source + ".o";
  const kept = cache.read(key, variant);
  if (kept) {
    writeFileSync(object, kept);
    return;
  }
  return {
    args: [...cache.tool.flags, source, "-o", object],
    save: () => cache.write(key, variant, readFileSync(object)),
  };
}

export type ProfileObjects = (paths: readonly string[]) => void | Promise<void>;
type Stage = { names?: string[]; capture?: ProfileObjects; objects?: NativeObjectStore };

/** Preserve input order even when clang finishes out of order. Precompiled large bodies stay unchanged. */
export function profileLinker(
  chosen: Pick<ClangTool, "compiler" | "version">,
  flags: string[],
  files: string[],
  link: (files: string[], output: string, extra: string[]) => void,
  jobs: number,
) {
  const object = (path: string) => (path.endsWith(".o") ? path : path + ".o");
  const sources = files.filter((path) => !path.endsWith(".o"));
  const objects = files.map(object);
  return async (output: string, extra: string[], { names = [], capture, objects: store }: Stage = {}) => {
    const options = [...flags, ...names, ...extra, "-c"];
    const cache = store && llvmObjectStore(store, { ...chosen, flags: options });
    const prefix = extra.includes("-fprofile-generate") ? "generate:" : "control:";
    const tasks = sources.flatMap<Task>((source) => {
      if (!cache || !source.endsWith(".ll")) return { args: [...options, source, "-o", object(source)] };
      // Hash each stage's actual input. The training callback may have changed a file.
      return llvmTask(cache, source, prefix + basename(source), objectHash(readFileSync(source))) ?? [];
    });
    await compileTasks(chosen.compiler, tasks, jobs);
    link(objects, output, extra);
    if (capture) await capture(sources.filter((source) => source.endsWith(".ll")).map(object));
  };
}
