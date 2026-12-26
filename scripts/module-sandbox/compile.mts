// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The program of the website's page /demos/module-sandbox/ (#9505), in the builds that the page compares. */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { typedEntryProgram } from "../../src/benchmarks/prepared-compile.ts";
import { compileIsolated, type IsolatedProgram } from "../../src/isolate/index.ts";
import { optimizeBinaryAsync } from "../../src/optimize.ts";
import { compileMulti, requiredPreparedAbortBodies } from "../../src/test262/test262-prepared-entry.ts";

export const DEMO = resolve(import.meta.dirname, "../../website/public/demos/module-sandbox");
const ENTRY = "app.js";
export const SOURCES: Readonly<Record<string, string>> = Object.fromEntries(
  ["payments.js", "report.js", ENTRY].map((file) => [file, readFileSync(join(DEMO, "program", file), "utf8")]),
);
/** The app's functions, in the order of the source: a box numbers its exports in this order. */
export const EXPORTS = [...SOURCES[ENTRY]!.matchAll(/^export function (\w+)\((\w*)\)/gm)].map(
  ([, name, parameter]) => ({ name: name!, arity: parameter ? 1 : 0 }),
);

async function compile(files: Record<string, string>, entry: string): Promise<Uint8Array> {
  const result = await compileMulti(files, entry, {
    allowJs: true,
    target: "linear",
    guardKeys: true,
    freezeBuiltIns: true,
    preserveDebugNames: true,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  const refused = requiredPreparedAbortBodies(result) ?? [];
  if (!result.success || refused.length > 0) {
    const reasons = [...result.errors.map(({ message }) => message), ...refused.map(({ detail }) => detail)];
    throw new Error(reasons.join("\n"));
  }
  return result.binary;
}

async function optimize(binary: Uint8Array): Promise<Uint8Array> {
  const result = await optimizeBinaryAsync(binary, { level: 3 });
  if (!result.optimized) throw new Error(result.warning ?? "wasm-opt changed nothing");
  return result.binary;
}

/** Each file in a box of its own. */
export const compileBoxes = (): Promise<IsolatedProgram> => compileIsolated(SOURCES, ENTRY, { compile, optimize });

/** All files in one memory. `named` is the module before wasm-opt, with the names of its functions. */
export async function compileMerged(): Promise<{ binary: Uint8Array; named: Uint8Array }> {
  const { files, entry } = typedEntryProgram(SOURCES[ENTRY]!, EXPORTS, ENTRY);
  const named = await compile({ ...SOURCES, ...files }, entry);
  return { binary: await optimize(named), named };
}
