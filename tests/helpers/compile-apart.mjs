// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9387) Compiles the program on stdin with the options in the first argument and writes the result, serialized. With
// a second argument stdin holds several files, by their name, and the argument names the one to start with.
// With --project, resolve that entry on disk instead.
import { text } from "node:stream/consumers";
import { serialize } from "node:v8";
import { compile, compileMulti, compileProject } from "../../src/index.ts";

const [options, entry, mode] = process.argv.slice(2);
const input = await text(process.stdin);
const settings = JSON.parse(options);
async function build() {
  if (mode === "--commands") {
    const { nodeCommands } = await import("../../scripts/node-tests/wasi-command.mts");
    // JSON encodes an omitted map before startup options as null.
    const [root, entry, children, map, startup] = JSON.parse(input);
    return nodeCommands(root, entry, children, map ?? undefined, startup);
  }
  const result =
    mode === "--project"
      ? await compileProject(entry, settings)
      : entry
        ? await compileMulti(JSON.parse(input), entry, settings)
        : await compile(input, settings);
  // A program that reads the clock has no import object until the clock is supplied.
  delete result.importObject;
  return result;
}
process.stdout.write(serialize(await build()), () => process.exit());
