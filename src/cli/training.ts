// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { CompileOptions } from "../index.js";
import { NativeBuildError } from "../native/clang.js";
import { wrapCompiledExports } from "../runtime.js";

const COUNTERS = ".profraw";
/** Where a program with counters of clang reads the place for them. */
const PLACE = "LLVM_PROFILE_FILE";

/** Why these options leave nothing that `--train` could run, if they do. */
export function trainingConflict(options: Readonly<Record<string, unknown>>): string | undefined {
  const [other] = Object.entries(options).find(([, isSet]) => isSet) ?? [];
  return other && `--train cannot be combined with ${other}`;
}

/** The default export of `file`, a function that gets `what`. */
async function defaultFunction(file: string, what: string) {
  const { default: run } = (await import(pathToFileURL(resolve(file)).href)) as { default?: unknown };
  if (typeof run !== "function") throw new Error(`${file} needs a default export: a function that gets ${what}`);
  return run;
}

/** (#10701) Uses the program's exports on sample data. */
export async function loadTraining(file: string): Promise<NonNullable<CompileOptions["train"]>> {
  const run = await defaultFunction(file, "the program's exports");
  return (exports, result) => run(wrapCompiledExports(result, exports));
}

/**
 * (#10733) Starts a native program on sample data and waits until it has ended. The program finds in its environment where
 * to write what it has counted; `folder` gets a file for each process.
 */
export async function loadNativeTraining(file: string) {
  const run = await defaultFunction(file, "the path of the program");
  return async (program: string, folder: string): Promise<string[]> => {
    const before = process.env[PLACE];
    process.env[PLACE] = join(folder, `%p${COUNTERS}`);
    try {
      await run(program);
    } catch (error) {
      throw new NativeBuildError(`${file} failed: ${error instanceof Error ? error.message : error}`);
    } finally {
      if (before === undefined) Reflect.deleteProperty(process.env, PLACE);
      else process.env[PLACE] = before;
    }
    const counted = readdirSync(folder).filter((name) => name.endsWith(COUNTERS));
    if (!counted.length)
      throw new NativeBuildError(
        `no process of the program has written its counters. ${file} has to start it and to wait for its end, by itself or by SIGTERM. A crash writes none.`,
      );
    return counted.map((name) => join(folder, name));
  };
}
