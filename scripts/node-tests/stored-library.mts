// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Node's modules, compiled once for all the tests of a run (#8635): a test alone with them takes over ten minutes.
 *
 *   npx tsx scripts/node-tests/stored-library.mts <out> <list of test files>
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { type CompiledLibrary, decodeLibrary } from "../../src/compiler/program-library.ts";
import { compileRealmLibrary } from "../../src/test262/compile-realm-library.ts";
import { nodeLibraryScript, type NodeParts } from "../node-lib/commonjs.mts";
import { NodeLibrary } from "../node-lib/lib-source.mts";
import { CHECKOUT } from "./fetch.mjs";
import { loadTestGraph } from "./graph.mts";

export interface StoredLibrary {
  /** The modules it can give a program. */
  readonly builtins: ReadonlySet<string>;
  readonly compiled: CompiledLibrary;
}

export const readLibrary = (path: string): StoredLibrary => ({
  builtins: new Set(JSON.parse(readFileSync(`${path}.json`, "utf8")) as string[]),
  compiled: decodeLibrary(readFileSync(path)),
});

const SELF = fileURLToPath(import.meta.url);
const MEMORY_MB = 14_000;

/** Share a script goal and the host's random source. The test runner drains timers before returning. */
export const NODE_SCRIPT_OPTIONS = { fileName: "test.js", scriptGoal: true, hostServices: "random" } as const;

/** Only Node's implementation is privileged to use the compiler's internal calls. Keep the test in its own script. */
export function compileNodeLibrary(library: NodeLibrary, builtins: readonly string[]): Promise<Uint8Array> {
  return compileRealmLibrary(nodeLibraryScript(library, builtins, library.checkout), NODE_SCRIPT_OPTIONS);
}

/**
 * Compiles Node's modules for the tests of the file `list` to `path`, unless that was done with the same `compiler` for
 * the same tests. What it was done with is written last, so that a run that was stopped leaves nothing to take.
 */
export function storeLibrary(path: string, list: string, compiler: object): void {
  const key = JSON.stringify({ ...compiler, tests: readFileSync(list, "utf8") });
  const keyFile = `${path}.key.json`;
  if (existsSync(keyFile) && readFileSync(keyFile, "utf8") === key) return;
  rmSync(keyFile, { force: true });
  const child = [...process.execArgv, `--max-old-space-size=${MEMORY_MB}`, SELF, path, list];
  execFileSync(process.execPath, child, { stdio: "inherit" });
  writeFileSync(keyFile, key);
}

/** What the tests `files` ask for, where all of it is there. */
function builtinsOf(library: NodeLibrary, files: readonly string[]): string[] {
  const builtins = new Set<string>();
  const add = ({ builtins: asked }: NodeParts): void => asked.forEach((id) => builtins.add(id));
  for (const file of files) {
    const { missingModules, script, modules } = loadTestGraph(join(CHECKOUT, "test", file), CHECKOUT, library);
    const program = script ?? modules;
    if (program && !program.parts.vm && missingModules.length === 0) add(program.parts);
  }
  return [...builtins].sort();
}

if (process.argv[1] === SELF) {
  const [out, list] = process.argv.slice(2) as [string, string];
  const library = new NodeLibrary(CHECKOUT);
  const builtins = builtinsOf(library, readFileSync(list, "utf8").split("\n").filter(Boolean));
  writeFileSync(out, await compileNodeLibrary(library, builtins));
  writeFileSync(`${out}.json`, JSON.stringify(builtins));
}
