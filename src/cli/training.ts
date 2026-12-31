// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { CompileOptions } from "../index.js";
import { wrapCompiledExports } from "../runtime.js";

/** Why these options leave nothing that `--train` could run, if they do. */
export function trainingConflict(options: Readonly<Record<string, unknown>>): string | undefined {
  const [other] = Object.entries(options).find(([, isSet]) => isSet) ?? [];
  return other && `--train cannot be combined with ${other}`;
}

/** (#10701) The default export of `file`, a function that uses the program's exports on sample data. */
export async function loadTraining(file: string): Promise<NonNullable<CompileOptions["train"]>> {
  const { default: run } = (await import(pathToFileURL(resolve(file)).href)) as { default?: unknown };
  if (typeof run !== "function")
    throw new Error(`${file} needs a default export: a function that gets the program's exports`);
  return (exports, result) => run(wrapCompiledExports(result, exports));
}
