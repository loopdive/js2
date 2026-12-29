// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Measures the tests its parent names, one after the other: a program with Node's `process` needs more memory than a worker of vitest has. */
import { loadToolchain } from "../../scripts/ir-census/prepared-toolchain.mts";
import { NodeLibrary } from "../../scripts/node-lib/lib-source.mts";
import { measureFile } from "../../scripts/node-tests/measure.mts";
import { compileNodeLibrary } from "../../scripts/node-tests/stored-library.mts";
import { decodeLibrary } from "../../src/compiler/program-library.js";
import { REPO_ROOT } from "./repo-paths.js";

const tools = await loadToolchain(REPO_ROOT);
const [checkout, ...builtins] = process.argv.slice(2);
const stored = checkout
  ? {
      compiled: decodeLibrary(await compileNodeLibrary(new NodeLibrary(checkout), builtins)),
      builtins: new Set(builtins),
    }
  : undefined;
interface Request {
  id: number;
  root: string;
  name: string;
  fresh: boolean;
}

process.on("message", async ({ id, root, name, fresh }: Request) => {
  const phases: string[] = [];
  const row = await measureFile(tools, root, name, (phase) => phases.push(phase), fresh ? undefined : stored);
  if (process.connected) process.send!({ id, row, phases });
});
process.send!({ id: 0 });
