// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The program of the website's page /demos/module-sandbox/ (#9505), in the builds that the page compares. */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { typedEntryProgram } from "../../src/benchmarks/prepared-compile.ts";
import { compileIsolated, type IsolatedProgram } from "../../src/isolate/index.ts";
import { withContracts } from "../../src/isolate/contracts/index.ts";
import { keepObjectsApart } from "../../src/isolate/merged/index.ts";
import { optimizeBinaryAsync } from "../../src/optimize.ts";
import { compileMulti, requiredPreparedAbortBodies } from "../../src/test262/test262-prepared-entry.ts";

export const DEMO = resolve(import.meta.dirname, "../../website/public/demos/module-sandbox");

export interface Program {
  readonly sources: Readonly<Record<string, string>>;
  readonly entry: string;
  /** The contract for each package, by file. Plain JavaScript knows none, so `sources` leaves them out. */
  readonly contracts: Readonly<Record<string, string>>;
  readonly folder: string;
  /** The functions of the entry, in the order of the source: a box numbers its exports in this order. */
  readonly exports: readonly { readonly name: string; readonly arity: number }[];
}

const read = (folder: string, files: readonly string[]): Record<string, string> =>
  Object.fromEntries(files.map((file) => [file, readFileSync(join(DEMO, folder, file), "utf8")]));

/** The program in `folder` whose last file is the entry. */
function programIn(folder: string, files: readonly string[], contracts: Program["contracts"] = {}): Program {
  const sources = read(folder, files);
  const entry = files.at(-1)!;
  const exports = [...sources[entry]!.matchAll(/^export function (\w+)\((\w*)\)/gm)].map(([, name, parameter]) => ({
    name: name!,
    arity: parameter ? 1 : 0,
  }));
  return { sources, entry, exports, contracts, folder };
}

export const APP = programIn("program", ["payments.js", "report.js", "app.js"], {
  "report.js": "report.contract.d.ts",
});
/** One loop for each kind of accessor. */
export const ACCESSORS = programIn("accessors", ["store.js", "reader.js"]);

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

const underContract = ({ sources, contracts, folder }: Program) =>
  withContracts({ ...sources, ...read(folder, Object.values(contracts)) }, { contracts });

/** Each file in a box of its own. */
export function compileBoxes(program: Program): Promise<IsolatedProgram> {
  const { files, boxOf } = underContract(program);
  return compileIsolated(files, program.entry, { boxOf, compile, optimize });
}

/** All files in one memory, where no file changes an object of another. `named` is the module before wasm-opt, with the names of its functions. */
export async function compileMerged(program: Program): Promise<{ binary: Uint8Array; named: Uint8Array }> {
  const { files: bound, boxOf } = underContract(program);
  const { files: sources } = keepObjectsApart(bound, program.entry, { boxOf });
  const { files, entry } = typedEntryProgram(sources[program.entry]!, program.exports, program.entry);
  const named = await compile({ ...sources, ...files }, entry);
  return { binary: await optimize(named), named };
}
